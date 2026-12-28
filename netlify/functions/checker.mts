import { getStore } from "@netlify/blobs"
import type { Config } from "@netlify/functions"

const STORE_NAME = "kanshi"
const KEY_STATE = "state"
const KEY_HEARTBEATS = "heartbeats"

interface MonitorConfig {
	name: string
	url: string
}

type MonitorStatus = "up" | "down" | "unknown"

interface MonitorState {
	name: string
	url: string
	status: MonitorStatus
	last_checked_at: string | null
	response_time_ms: number | null
	uptime_pct: number
	consecutive_failures: number
	notification_sent: boolean
	prev_status: MonitorStatus
}

interface HeartbeatEntry {
	status: MonitorStatus
	status_code: number | null
	response_time_ms: number | null
	error: string | null
	checked_at: string
}

interface AllState {
	monitors: Record<string, MonitorState>
	last_checked_at: string | null
}

interface AllHeartbeats {
	[name: string]: HeartbeatEntry[]
}

const PRIVATE_IP_PATTERNS = [
	/^127\./,
	/^10\./,
	/^192\.168\./,
	/^0\.0\.0\.0$/,
	/^172\.(1[6-9]|2\d|3[01])\./,
	/^localhost$/,
	/^\[::1\]$/,
	/^\[fc00:/,
	/^\[fd00:/,
	/^::ffff:127\./,
	/^::ffff:10\./,
	/^::ffff:192\.168\./,
	/^::ffff:172\.(1[6-9]|2\d|3[01])\./,
]

export default async () => {
	if (process.env.DEV_MODE === "true") {
		return
	}

	const monitorsJson = process.env.MONITORS
	if (!monitorsJson) {
		return
	}

	let monitorConfigs: MonitorConfig[]
	try {
		monitorConfigs = parseMonitorConfigs(monitorsJson)
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err)
		console.error(`Failed to parse MONITORS env: ${message}`)
		return
	}

	if (monitorConfigs.length === 0) {
		return
	}

	const timeoutMs = parseEnvInt(process.env.CHECK_TIMEOUT_MS, 10000)
	const notifyAfter = parseEnvInt(process.env.NOTIFY_AFTER_FAILURES, 5)
	const retention = parseEnvInt(process.env.HEARTBEAT_RETENTION, 100)
	const discordUrl = process.env.DISCORD_WEBHOOK_URL

	const store = getStore(STORE_NAME)
	const state = await readState(store)
	const heartbeats = await readHeartbeats(store)
	const now = new Date().toISOString()

	const activeNames = new Set(monitorConfigs.map((m) => m.name))
	for (const name of Object.keys(state.monitors)) {
		if (!activeNames.has(name)) {
			delete state.monitors[name]
			delete heartbeats[name]
		}
	}

	for (const config of monitorConfigs) {
		let existing = state.monitors[config.name]

		if (!existing) {
			existing = createMonitorState(config.name, config.url)
			state.monitors[config.name] = existing
		} else if (existing.url !== config.url) {
			existing = createMonitorState(config.name, config.url)
			state.monitors[config.name] = existing
			delete heartbeats[config.name]
		}

		const result = await checkUrl(config.url, timeoutMs)
		const prevStatus = existing.status

		existing.last_checked_at = now
		existing.response_time_ms = result.response_time_ms ?? null
		existing.prev_status = prevStatus

		if (result.up) {
			existing.status = "up"
			existing.consecutive_failures = 0

			if (discordUrl && prevStatus === "down" && existing.notification_sent) {
				await sendDiscord(discordUrl, `${config.name} is back UP\n${config.url}`)
			}

			existing.notification_sent = false
		} else {
			existing.status = "down"
			existing.consecutive_failures++

			if (
				discordUrl &&
				existing.consecutive_failures >= notifyAfter &&
				!existing.notification_sent
			) {
				const sent = await sendDiscord(
					discordUrl,
					`${config.name} is DOWN (${existing.consecutive_failures} failures)\n${config.url}`,
				)
				if (sent) {
					existing.notification_sent = true
				}
			}
		}

		const heartbeat: HeartbeatEntry = {
			status: existing.status,
			status_code: result.status_code ?? null,
			response_time_ms: result.response_time_ms ?? null,
			error: result.error ?? null,
			checked_at: now,
		}

		if (!heartbeats[config.name]) {
			heartbeats[config.name] = []
		}
		heartbeats[config.name].push(heartbeat)
		heartbeats[config.name] = heartbeats[config.name].slice(-retention)
		existing.uptime_pct = calculateUptime(heartbeats[config.name])

		state.last_checked_at = now
		await persist(store, state, heartbeats)
	}
}

async function persist(
	store: ReturnType<typeof getStore>,
	state: AllState,
	heartbeats: AllHeartbeats,
): Promise<void> {
	try {
		await store.setJSON(KEY_STATE, state)
		await store.setJSON(KEY_HEARTBEATS, heartbeats)
	} catch (err) {
		console.error("Failed to persist state", err)
	}
}

export const config: Config = {
	schedule: "* * * * *",
}

function parseMonitorConfigs(json: string): MonitorConfig[] {
	const raw = JSON.parse(json)
	if (!Array.isArray(raw)) {
		throw new Error("MONITORS must be a JSON array")
	}
	const seen = new Set<string>()
	return raw.map((item): MonitorConfig => {
		if (typeof item.name !== "string" || typeof item.url !== "string") {
			throw new Error("Each monitor must have name and url strings")
		}
		const name = item.name as string
		const url = item.url as string
		if (name.trim().length === 0 || url.trim().length === 0) {
			throw new Error("Each monitor must have non-empty name and url")
		}
		if (seen.has(name)) {
			throw new Error(`Duplicate monitor name: ${name}`)
		}
		seen.add(name)
		return { name, url }
	})
}

function createMonitorState(name: string, url: string): MonitorState {
	return {
		name,
		url,
		status: "unknown",
		last_checked_at: null,
		response_time_ms: null,
		uptime_pct: 100,
		consecutive_failures: 0,
		notification_sent: false,
		prev_status: "unknown",
	}
}

async function readState(store: ReturnType<typeof getStore>): Promise<AllState> {
	const data = await store.get(KEY_STATE, { consistency: "strong", type: "json" })
	if (data && typeof data === "object" && data.monitors) {
		return data as AllState
	}
	return { monitors: {}, last_checked_at: null }
}

async function readHeartbeats(store: ReturnType<typeof getStore>): Promise<AllHeartbeats> {
	const data = await store.get(KEY_HEARTBEATS, { consistency: "strong", type: "json" })
	if (data && typeof data === "object") {
		return data as AllHeartbeats
	}
	return {}
}

async function checkUrl(
	url: string,
	timeoutMs: number,
): Promise<{
	up: boolean
	status_code?: number
	response_time_ms?: number
	error?: string
}> {
	let parsed: URL
	try {
		parsed = new URL(url)
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return { up: false, error: `Unsupported protocol: ${parsed.protocol}` }
		}
	} catch {
		return { up: false, error: "Invalid URL" }
	}

	if (isPrivateHost(parsed.hostname)) {
		return { up: false, error: "Private network not allowed" }
	}

	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), timeoutMs)
	const start = Date.now()

	try {
		let response = await fetch(url, {
			method: "HEAD",
			redirect: "manual",
			signal: controller.signal,
		})

		if (response.status === 405 || response.status === 501) {
			if (response.body) {
				await response.body.cancel().catch(() => {})
			}
			response = await fetch(url, {
				method: "GET",
				redirect: "manual",
				signal: controller.signal,
			})
		}

		const responseTime = Date.now() - start
		clearTimeout(timeout)

		if (response.body) {
			await response.body.cancel().catch(() => {})
		}

		if (response.status >= 400) {
			const statusText = response.statusText ? ` ${response.statusText}` : ""
			return {
				up: false,
				status_code: response.status,
				response_time_ms: responseTime,
				error: `HTTP ${response.status}${statusText}`,
			}
		}

		return {
			up: true,
			status_code: response.status,
			response_time_ms: responseTime,
		}
	} catch (err) {
		clearTimeout(timeout)
		const message = err instanceof Error ? err.message : String(err)
		const truncated = message.length > 200 ? message.slice(0, 200) : message
		return { up: false, error: truncated }
	}
}

function isPrivateHost(hostname: string): boolean {
	return PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(hostname))
}

function parseEnvInt(value: string | undefined, fallback: number): number {
	if (value === undefined) return fallback
	const parsed = parseInt(value, 10)
	if (isNaN(parsed) || parsed <= 0) return fallback
	return parsed
}

function calculateUptime(heartbeats: HeartbeatEntry[]): number {
	if (heartbeats.length === 0) {
		return 100
	}
	const upCount = heartbeats.filter((h) => h.status === "up").length
	return Math.round((upCount / heartbeats.length) * 100 * 100) / 100
}

async function sendDiscord(webhookUrl: string, content: string): Promise<boolean> {
	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), 10_000)
	try {
		const res = await fetch(webhookUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
			signal: controller.signal,
		})
		if (!res.ok) {
			const body = await res.text().catch(() => "")
			console.error(`Discord webhook failed: ${res.status} ${body.slice(0, 200)}`)
			return false
		}
		return true
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err)
		console.error(`Discord webhook request failed: ${message}`)
		return false
	} finally {
		clearTimeout(timeout)
	}
}

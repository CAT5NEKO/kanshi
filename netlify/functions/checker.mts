import { getStore } from "@netlify/blobs"
import type { Config } from "@netlify/functions"
import { parseMonitorConfigs, type MonitorConfig } from "../lib/config"
import { sendDiscord } from "../lib/discord"
import { acquireLock, releaseLock } from "../lib/lock"
import {
	calculateUptime,
	createMonitorState,
	evaluateCheck,
	type AllHeartbeats,
	type AllState,
	type HeartbeatEntry,
} from "../lib/monitor"
import { checkUrl } from "../lib/network"

const STORE_NAME = "kanshi"
const KEY_STATE = "state"
const KEY_HEARTBEATS = "heartbeats"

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

	const timeoutMs = parseEnvInt(process.env.CHECK_TIMEOUT_MS, 10000)
	const notifyAfter = parseEnvInt(process.env.NOTIFY_AFTER_FAILURES, 5)
	const retention = parseEnvInt(process.env.HEARTBEAT_RETENTION, 100)
	const discordUrl = process.env.DISCORD_WEBHOOK_URL

	const store = getStore(STORE_NAME)
	const lock = await acquireLock(store)
	if (!lock) {
		console.log("Skipping check because another invocation is running")
		return
	}

	try {
		const state = await readState(store)
		const heartbeats = await readHeartbeats(store)
		const now = new Date().toISOString()

		const activeNames = new Set(monitorConfigs.map((monitor) => monitor.name))
		for (const name of Object.keys(state.monitors)) {
			if (!activeNames.has(name)) {
				delete state.monitors[name]
				delete heartbeats[name]
			}
		}

		if (monitorConfigs.length === 0) {
			state.last_checked_at = now
			await persist(store, state, heartbeats)
			return
		}

		for (const config of monitorConfigs) {
			let existing = state.monitors[config.name]

			if (!existing) {
				existing = createMonitorState(config.name, config.url)
			} else if (existing.url !== config.url) {
				existing = createMonitorState(config.name, config.url)
				delete heartbeats[config.name]
			}

			const result = await checkUrl(config.url, timeoutMs)
			if (!result.up) {
				console.error(
					JSON.stringify({
						message: "Monitor check failed",
						monitor: config.name,
						url: config.url,
						checked_at: now,
						status_code: result.status_code ?? null,
						response_time_ms: result.response_time_ms ?? null,
						error: result.error ?? null,
						headers: result.diagnostics?.headers ?? null,
						body: result.diagnostics?.body ?? null,
					}),
				)
			}
			const evaluation = evaluateCheck(existing, result, now, notifyAfter, Boolean(discordUrl))
			let nextState = evaluation.nextState

			if (evaluation.notification && discordUrl) {
				const sent = await sendDiscord(discordUrl, evaluation.notification.content)
				if (sent && evaluation.notification.kind === "down") {
					nextState = { ...nextState, notification_sent: true }
				}
			}

			const heartbeat: HeartbeatEntry = {
				status: nextState.status,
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
			nextState = {
				...nextState,
				uptime_pct: calculateUptime(heartbeats[config.name]),
			}
			state.monitors[config.name] = nextState

			state.last_checked_at = now
			await persist(store, state, heartbeats)
		}
	} finally {
		try {
			await releaseLock(store, lock)
		} catch (err) {
			console.error("Failed to release check lock", err)
		}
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

function parseEnvInt(value: string | undefined, fallback: number): number {
	if (value === undefined) return fallback
	const parsed = parseInt(value, 10)
	if (isNaN(parsed) || parsed <= 0) return fallback
	return parsed
}

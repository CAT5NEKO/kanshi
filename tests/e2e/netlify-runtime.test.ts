import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

interface MonitorState {
	name: string
	url: string
	status: string
	consecutive_failures: number
	notification_sent: boolean
	prev_status: string
	uptime_pct: number
}

interface HeartbeatEntry {
	status: string
	status_code: number | null
	response_time_ms: number | null
	error: string | null
	checked_at: string
}

interface StatusResponse {
	monitors: Record<string, MonitorState>
	last_checked_at: string | null
}

interface DetailResponse {
	monitor: MonitorState
	heartbeats: HeartbeatEntry[]
}

interface RecordedWebhook {
	body: string
	failed: boolean
}

const PROJECT_ROOT = process.cwd()
const NETLIFY_BIN = path.resolve(PROJECT_ROOT, "node_modules/.bin/netlify")

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

async function getFreePort(): Promise<number> {
	const server = createServer()
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	const { port } = server.address() as AddressInfo
	await new Promise<void>((resolve, reject) => {
		server.close((err) => (err ? reject(err) : resolve()))
	})
	return port
}

async function listenServer(
	handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; port: number }> {
	const server = createServer(handler)
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	const { port } = server.address() as AddressInfo
	return { server, port }
}

async function closeServer(server: Server): Promise<void> {
	if (!server.listening) {
		return
	}
	server.closeAllConnections()
	await new Promise<void>((resolve, reject) => {
		server.close((err) => (err ? reject(err) : resolve()))
	})
}

function copyProject(destination: string): void {
	const directories = ["src", "netlify"]
	const files = [
		"index.html",
		"vite.config.ts",
		"vite-env.d.ts",
		"tsconfig.json",
		"tsconfig.app.json",
		"tsconfig.functions.json",
		"package.json",
	]
	for (const directory of directories) {
		cpSync(path.join(PROJECT_ROOT, directory), path.join(destination, directory), {
			recursive: true,
		})
	}
	for (const file of files) {
		cpSync(path.join(PROJECT_ROOT, file), path.join(destination, file))
	}
	symlinkSync(path.join(PROJECT_ROOT, "node_modules"), path.join(destination, "node_modules"), "dir")
}

async function stopProcess(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.pid === undefined) {
		return
	}
	const pid = child.pid
	try {
		process.kill(-pid, "SIGTERM")
	} catch {
		child.kill("SIGTERM")
	}
	await Promise.race([once(child, "exit"), wait(5000)])
	if (child.exitCode === null) {
		try {
			process.kill(-pid, "SIGKILL")
		} catch {
			child.kill("SIGKILL")
		}
		await Promise.race([once(child, "exit"), wait(1000)])
	}
}

describe("Netlify local runtime", () => {
	let tempDir: string | undefined
	let proxyPort = 0
	let netlifyProcess: ChildProcess | undefined
	let netlifyLogs = ""
	let targetServer: Server | undefined
	let webhookServer: Server | undefined
	let targetRequests = 0
	const webhookRequests: RecordedWebhook[] = []
	let webhookFailuresRemaining = 0
	let cliEnv: NodeJS.ProcessEnv = {}

	async function apiGet<T>(pathname: string): Promise<{ status: number; body: T; cacheControl: string | null }> {
		const response = await fetch(`http://127.0.0.1:${proxyPort}${pathname}`)
		const body = (await response.json()) as T
		return {
			status: response.status,
			body,
			cacheControl: response.headers.get("cache-control"),
		}
	}

	async function getStatus(): Promise<StatusResponse> {
		const response = await apiGet<StatusResponse>("/api/status")
		expect(response.status).toBe(200)
		return response.body
	}

	async function invokeChecker(): Promise<void> {
		await execFileAsync(
			NETLIFY_BIN,
			["functions:invoke", "checker", "--port", String(proxyPort), "--offline"],
			{
				cwd: tempDir,
				env: cliEnv,
				timeout: 30_000,
			},
		)
	}

	beforeAll(async () => {
		tempDir = mkdtempSync(path.join(tmpdir(), "kanshi-e2e-"))
		copyProject(tempDir)

		const target = await listenServer((_req, res) => {
			targetRequests++
			res.writeHead(200)
			res.end("ok")
		})
		targetServer = target.server

		const webhook = await listenServer((req, res) => {
			const chunks: Buffer[] = []
			req.on("data", (chunk: Buffer) => chunks.push(chunk))
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8")
				if (webhookFailuresRemaining > 0) {
					webhookFailuresRemaining--
					webhookRequests.push({ body, failed: true })
					res.writeHead(500)
					res.end("temporary failure")
					return
				}
				webhookRequests.push({ body, failed: false })
				res.writeHead(204)
				res.end()
			})
		})
		webhookServer = webhook.server

		proxyPort = await getFreePort()
		const vitePort = await getFreePort()
		const functionsPort = await getFreePort()

		cliEnv = {
			...process.env,
			CI: "true",
			BROWSER: "none",
			NETLIFY_TELEMETRY_DISABLED: "1",
		}

		const env: NodeJS.ProcessEnv = {
			...cliEnv,
			DEV_MODE: "false",
			MONITORS: JSON.stringify([
				{ name: "Blocked", url: `http://127.0.0.1:${target.port}/ok` },
				{ name: "Blocked2", url: `http://127.0.0.1:${target.port}/ok` },
			]),
			DISCORD_WEBHOOK_URL: `http://127.0.0.1:${webhook.port}/webhook`,
			NOTIFY_AFTER_FAILURES: "2",
			CHECK_TIMEOUT_MS: "2000",
			HEARTBEAT_RETENTION: "10",
		}

		netlifyProcess = spawn(
			NETLIFY_BIN,
			[
				"dev",
				"--offline",
				"--no-open",
				"--skip-gitignore",
				"--port",
				String(proxyPort),
				"--target-port",
				String(vitePort),
				"--functions-port",
				String(functionsPort),
				"--command",
				`npm run dev -- --port ${vitePort} --strictPort`,
			],
			{
				cwd: tempDir,
				env,
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			},
		)
		netlifyProcess.stdout?.on("data", (chunk: Buffer) => {
			netlifyLogs += chunk.toString()
		})
		netlifyProcess.stderr?.on("data", (chunk: Buffer) => {
			netlifyLogs += chunk.toString()
		})

		const deadline = Date.now() + 180_000
		let ready = false
		while (Date.now() < deadline) {
			if (netlifyProcess.exitCode !== null) {
				throw new Error(`netlify dev exited early:\n${netlifyLogs}`)
			}
			try {
				const response = await fetch(`http://127.0.0.1:${proxyPort}/api/status`, {
					signal: AbortSignal.timeout(1000),
				})
				if (response.status === 200) {
					ready = true
					break
				}
			} catch {
				await wait(500)
			}
		}
		if (!ready) {
			throw new Error(`netlify dev did not become ready:\n${netlifyLogs}`)
		}
	})

	afterAll(async () => {
		if (netlifyProcess) {
			await stopProcess(netlifyProcess)
		}
		if (targetServer) {
			await closeServer(targetServer)
		}
		if (webhookServer) {
			await closeServer(webhookServer)
		}
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true })
		}
	})

	it("serves real state instead of dev mock data when DEV_MODE is false", async () => {
		const response = await apiGet<StatusResponse>("/api/status")
		expect(response.status).toBe(200)
		expect(response.cacheControl).toBe("no-cache")
		expect(response.body).toEqual({ monitors: {}, last_checked_at: null })
	})

	it("returns 404 for an unknown monitor", async () => {
		const response = await apiGet<{ error: string }>("/api/status/Unknown")
		expect(response.status).toBe(404)
		expect(response.body.error).toBe("Monitor not found")
	})

	it("blocks private target URLs and records check failures", async () => {
		await invokeChecker()
		const status = await getStatus()
		expect(status.monitors.Blocked.status).toBe("down")
		expect(status.monitors.Blocked.consecutive_failures).toBe(1)
		expect(status.monitors.Blocked.notification_sent).toBe(false)
		expect(status.monitors.Blocked2.consecutive_failures).toBe(1)
		expect(webhookRequests).toHaveLength(0)
		expect(targetRequests).toBe(0)

		const detail = await apiGet<DetailResponse>("/api/status/Blocked")
		expect(detail.status).toBe(200)
		expect(detail.body.heartbeats).toHaveLength(1)
		expect(detail.body.heartbeats[0]).toMatchObject({
			status: "down",
			status_code: null,
			response_time_ms: null,
			error: "Private network not allowed",
		})
	})

	it("persists failed notifications and retries until delivery succeeds", async () => {
		webhookFailuresRemaining = 2
		await invokeChecker()

		let status = await getStatus()
		expect(status.monitors.Blocked.consecutive_failures).toBe(2)
		expect(status.monitors.Blocked.notification_sent).toBe(false)
		expect(status.monitors.Blocked2.notification_sent).toBe(false)
		expect(webhookRequests).toHaveLength(2)
		expect(webhookRequests.every((request) => request.failed)).toBe(true)

		await invokeChecker()
		status = await getStatus()
		expect(status.monitors.Blocked.consecutive_failures).toBe(3)
		expect(status.monitors.Blocked.notification_sent).toBe(true)
		expect(status.monitors.Blocked2.notification_sent).toBe(true)
		expect(webhookRequests).toHaveLength(4)

		const delivered = webhookRequests.filter((request) => !request.failed)
		expect(delivered).toHaveLength(2)
		const contents = delivered.map(
			(request) => (JSON.parse(request.body) as { content: string }).content,
		)
		expect(contents).toEqual(
			expect.arrayContaining([
				expect.stringContaining("Blocked is DOWN (3 failures)"),
				expect.stringContaining("Blocked2 is DOWN (3 failures)"),
			]),
		)
		for (const request of delivered) {
			const parsed = JSON.parse(request.body) as {
				content: string
				allowed_mentions: { parse: string[] }
			}
			expect(parsed.allowed_mentions).toEqual({ parse: [] })
		}
	})

	it("does not resend notifications after delivery succeeded", async () => {
		const before = webhookRequests.length
		await invokeChecker()
		const status = await getStatus()
		expect(status.monitors.Blocked.consecutive_failures).toBe(4)
		expect(status.monitors.Blocked.notification_sent).toBe(true)
		expect(webhookRequests).toHaveLength(before)

		const detail = await apiGet<DetailResponse>("/api/status/Blocked")
		expect(detail.body.heartbeats).toHaveLength(4)
		expect(detail.body.monitor.uptime_pct).toBe(0)
	})

	it("serves the application page through the Netlify proxy", async () => {
		const response = await fetch(`http://127.0.0.1:${proxyPort}/`)
		expect(response.status).toBe(200)
		const html = await response.text()
		expect(html).toContain('<div id="root"></div>')
	})
})

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { sendDiscord } from "./discord"

interface RecordedRequest {
	path: string
	method: string
	contentType: string
	body: string
}

interface TestServer {
	url: string
	requests: RecordedRequest[]
	close: () => Promise<void>
}

async function startServer(): Promise<TestServer> {
	const requests: RecordedRequest[] = []
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = []
		req.on("data", (chunk: Buffer) => chunks.push(chunk))
		req.on("end", () => {
			requests.push({
				path: req.url ?? "",
				method: req.method ?? "",
				contentType: req.headers["content-type"] ?? "",
				body: Buffer.concat(chunks).toString("utf8"),
			})
			if (req.url === "/fail") {
				res.writeHead(429)
				res.end("rate limited")
				return
			}
			if (req.url === "/slow") {
				const timer = setTimeout(() => {
					if (!res.destroyed) {
						res.writeHead(204)
						res.end()
					}
				}, 300)
				res.on("close", () => clearTimeout(timer))
				return
			}
			res.writeHead(204)
			res.end()
		})
	})
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve)
	})
	const { port } = server.address() as AddressInfo
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () =>
			new Promise<void>((resolve, reject) => {
				if (!server.listening) {
					resolve()
					return
				}
				server.closeAllConnections()
				server.close((err) => {
					if (err) {
						reject(err)
					} else {
						resolve()
					}
				})
			}),
	}
}

describe("sendDiscord", () => {
	let server: TestServer
	let errorSpy: ReturnType<typeof vi.spyOn>

	beforeAll(async () => {
		server = await startServer()
		errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
	})

	afterAll(async () => {
		errorSpy.mockRestore()
		await server.close()
	})

	it("posts content with mention restrictions", async () => {
		const sent = await sendDiscord(`${server.url}/webhook`, "Example is DOWN", 2000)
		expect(sent).toBe(true)
		const request = server.requests.find((entry) => entry.path === "/webhook")
		expect(request?.method).toBe("POST")
		expect(request?.contentType).toBe("application/json")
		expect(JSON.parse(request?.body ?? "{}")).toEqual({
			content: "Example is DOWN",
			allowed_mentions: { parse: [] },
		})
	})

	it("returns false and logs non-success responses", async () => {
		errorSpy.mockClear()
		const sent = await sendDiscord(`${server.url}/fail`, "Example is DOWN", 2000)
		expect(sent).toBe(false)
		expect(errorSpy).toHaveBeenCalled()
		expect(errorSpy.mock.calls.flat().join(" ")).toContain("429")
	})

	it("returns false and logs when the request times out", async () => {
		errorSpy.mockClear()
		const sent = await sendDiscord(`${server.url}/slow`, "Example is DOWN", 50)
		expect(sent).toBe(false)
		expect(errorSpy).toHaveBeenCalled()
	})

	it("returns false and logs when the connection fails", async () => {
		errorSpy.mockClear()
		await server.close()
		const sent = await sendDiscord(`${server.url}/webhook`, "Example is DOWN", 500)
		expect(sent).toBe(false)
		expect(errorSpy).toHaveBeenCalled()
	})
})

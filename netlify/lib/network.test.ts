import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { checkUrl, isBlockedIp } from "./network"

interface RecordedRequest {
	path: string
	method: string
}

interface TestServer {
	url: string
	requests: RecordedRequest[]
	close: () => Promise<void>
}

async function startServer(
	handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<TestServer> {
	const requests: RecordedRequest[] = []
	const server = createServer((req, res) => {
		requests.push({ path: req.url ?? "", method: req.method ?? "" })
		handler(req, res)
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

describe("checkUrl against a real HTTP server", () => {
	let server: TestServer

	beforeAll(async () => {
		server = await startServer((req, res) => {
			switch (req.url) {
				case "/ok":
					res.writeHead(200, { "Content-Type": "text/plain" })
					res.end("ok")
					break
				case "/redirect":
					res.writeHead(302, { Location: "/ok" })
					res.end()
					break
				case "/not-found":
					res.writeHead(404)
					res.end("missing")
					break
				case "/server-error":
					res.writeHead(500)
					res.end("error")
					break
				case "/unavailable":
					res.writeHead(503)
					res.end("unavailable")
					break
				case "/head-not-allowed":
					if (req.method === "HEAD") {
						res.writeHead(405)
						res.end()
					} else {
						res.writeHead(200)
						res.end("ok")
					}
					break
				case "/head-not-implemented":
					if (req.method === "HEAD") {
						res.writeHead(501)
						res.end()
					} else {
						res.writeHead(200)
						res.end("ok")
					}
					break
				case "/head-error":
					if (req.method === "HEAD") {
						res.writeHead(500)
						res.end()
					} else {
						res.writeHead(200)
						res.end("ok")
					}
					break
				case "/slow": {
					const timer = setTimeout(() => {
						if (!res.destroyed) {
							res.writeHead(200)
							res.end("slow")
						}
					}, 500)
					res.on("close", () => clearTimeout(timer))
					break
				}
				default:
					res.writeHead(404)
					res.end()
			}
		})
	})

	afterAll(async () => {
		await server.close()
	})

	it.each([
		["/ok", 200, true],
		["/redirect", 302, true],
		["/not-found", 404, false],
		["/server-error", 500, false],
		["/unavailable", 503, false],
	])("classifies %s with status %i as up=%s", async (path, status, up) => {
		const result = await checkUrl(`${server.url}${path}`, 2000, {
			allowPrivateHosts: true,
		})
		expect(result.up).toBe(up)
		expect(result.status_code).toBe(status)
		expect(typeof result.response_time_ms).toBe("number")
	})

	it("falls back to GET when HEAD returns 405", async () => {
		const before = server.requests.length
		const result = await checkUrl(`${server.url}/head-not-allowed`, 2000, {
			allowPrivateHosts: true,
		})
		const requests = server.requests.slice(before)
		expect(result.up).toBe(true)
		expect(result.status_code).toBe(200)
		expect(requests.map((request) => request.method)).toEqual(["HEAD", "GET"])
	})

	it("falls back to GET when HEAD returns 501", async () => {
		const before = server.requests.length
		const result = await checkUrl(`${server.url}/head-not-implemented`, 2000, {
			allowPrivateHosts: true,
		})
		const requests = server.requests.slice(before)
		expect(result.up).toBe(true)
		expect(requests.map((request) => request.method)).toEqual(["HEAD", "GET"])
	})

	it("does not fall back to GET when HEAD returns 500", async () => {
		const before = server.requests.length
		const result = await checkUrl(`${server.url}/head-error`, 2000, {
			allowPrivateHosts: true,
		})
		const requests = server.requests.slice(before)
		expect(result.up).toBe(false)
		expect(result.status_code).toBe(500)
		expect(requests.map((request) => request.method)).toEqual(["HEAD"])
	})

	it("aborts requests that exceed the timeout", async () => {
		const result = await checkUrl(`${server.url}/slow`, 50, {
			allowPrivateHosts: true,
		})
		expect(result.up).toBe(false)
		expect(result.error).toBeTruthy()
		expect(result.status_code).toBeUndefined()
	})

	it("blocks literal private IPv4 addresses", async () => {
		const result = await checkUrl(`${server.url}/ok`, 2000)
		expect(result).toEqual({ up: false, error: "Private network not allowed" })
	})

	it("blocks localhost resolved through DNS", async () => {
		const result = await checkUrl("http://localhost:3000/ok", 2000)
		expect(result).toEqual({ up: false, error: "Private network not allowed" })
	})

	it("blocks loopback IPv6 addresses", async () => {
		const result = await checkUrl("http://[::1]:3000/ok", 2000)
		expect(result).toEqual({ up: false, error: "Private network not allowed" })
	})

	it("blocks hostnames resolving to private addresses", async () => {
		const result = await checkUrl("https://internal.example", 2000, {
			resolveHost: async () => ["10.0.0.5"],
		})
		expect(result).toEqual({ up: false, error: "Private network not allowed" })
	})

	it("blocks when any resolved address is private", async () => {
		const result = await checkUrl("https://mixed.example", 2000, {
			resolveHost: async () => ["93.184.216.34", "192.168.1.10"],
		})
		expect(result).toEqual({ up: false, error: "Private network not allowed" })
	})

	it("reports DNS lookup failures", async () => {
		const result = await checkUrl("https://missing.example", 2000, {
			resolveHost: async () => {
				throw new Error("ENOTFOUND")
			},
		})
		expect(result).toEqual({ up: false, error: "DNS lookup failed" })
	})

	it("times out slow DNS lookups within the configured timeout", async () => {
		const startedAt = Date.now()
		const result = await checkUrl("https://slow-dns.example", 50, {
			resolveHost: () => new Promise<string[]>(() => {}),
		})
		expect(result).toEqual({ up: false, error: "DNS lookup failed" })
		expect(Date.now() - startedAt).toBeLessThan(500)
	})

	it("rejects unsupported protocols and invalid URLs", async () => {
		expect(await checkUrl("ftp://example.com/file", 1000)).toEqual({
			up: false,
			error: "Unsupported protocol: ftp:",
		})
		expect(await checkUrl("not a url", 1000)).toEqual({
			up: false,
			error: "Invalid URL",
		})
	})
})

describe("isBlockedIp", () => {
	it.each([
		"0.0.0.0",
		"10.0.0.1",
		"100.64.0.1",
		"127.0.0.1",
		"169.254.169.254",
		"172.16.0.1",
		"172.31.255.255",
		"192.0.2.1",
		"192.168.1.1",
		"198.18.0.1",
		"198.51.100.1",
		"203.0.113.1",
		"224.0.0.1",
		"240.0.0.1",
		"::",
		"::1",
		"fc00::1",
		"fd12::1",
		"fe80::1",
		"ff02::1",
		"2001:db8::1",
		"::ffff:127.0.0.1",
		"::ffff:10.0.0.1",
		"not-an-ip",
	])("blocks %s", (address) => {
		expect(isBlockedIp(address)).toBe(true)
	})

	it.each([
		"1.1.1.1",
		"8.8.8.8",
		"93.184.216.34",
		"172.15.255.255",
		"172.32.0.0",
		"2606:4700:4700::1111",
		"2001:4860:4860::8888",
		"::ffff:8.8.8.8",
	])("allows public address %s", (address) => {
		expect(isBlockedIp(address)).toBe(false)
	})
})

import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"
import type { CheckResult } from "./monitor"

const blockedAddresses = new BlockList()

blockedAddresses.addSubnet("0.0.0.0", 8, "ipv4")
blockedAddresses.addSubnet("10.0.0.0", 8, "ipv4")
blockedAddresses.addSubnet("100.64.0.0", 10, "ipv4")
blockedAddresses.addSubnet("127.0.0.0", 8, "ipv4")
blockedAddresses.addSubnet("169.254.0.0", 16, "ipv4")
blockedAddresses.addSubnet("172.16.0.0", 12, "ipv4")
blockedAddresses.addSubnet("192.0.0.0", 24, "ipv4")
blockedAddresses.addSubnet("192.0.2.0", 24, "ipv4")
blockedAddresses.addSubnet("192.168.0.0", 16, "ipv4")
blockedAddresses.addSubnet("198.18.0.0", 15, "ipv4")
blockedAddresses.addSubnet("198.51.100.0", 24, "ipv4")
blockedAddresses.addSubnet("203.0.113.0", 24, "ipv4")
blockedAddresses.addSubnet("224.0.0.0", 4, "ipv4")
blockedAddresses.addSubnet("240.0.0.0", 4, "ipv4")

blockedAddresses.addAddress("::", "ipv6")
blockedAddresses.addAddress("::1", "ipv6")
blockedAddresses.addSubnet("64:ff9b::", 96, "ipv6")
blockedAddresses.addSubnet("100::", 64, "ipv6")
blockedAddresses.addSubnet("2001::", 32, "ipv6")
blockedAddresses.addSubnet("2001:db8::", 32, "ipv6")
blockedAddresses.addSubnet("2002::", 16, "ipv6")
blockedAddresses.addSubnet("fc00::", 7, "ipv6")
blockedAddresses.addSubnet("fe80::", 10, "ipv6")
blockedAddresses.addSubnet("ff00::", 8, "ipv6")

export type HostResolver = (hostname: string) => Promise<string[]>

export interface CheckUrlOptions {
	allowPrivateHosts?: boolean
	resolveHost?: HostResolver
}

interface NormalizedIp {
	address: string
	family: "ipv4" | "ipv6"
}

function normalizeIp(value: string): NormalizedIp | null {
	const zoneIndex = value.indexOf("%")
	const withoutZone = zoneIndex >= 0 ? value.slice(0, zoneIndex) : value
	const lower = withoutZone.toLowerCase()

	if (lower.startsWith("::ffff:")) {
		const ipv4 = lower.slice(7)
		if (isIP(ipv4) === 4) {
			return { address: ipv4, family: "ipv4" }
		}
	}

	const version = isIP(lower)
	if (version === 4) {
		return { address: lower, family: "ipv4" }
	}
	if (version === 6) {
		return { address: lower, family: "ipv6" }
	}
	return null
}

export function isBlockedIp(value: string): boolean {
	const normalized = normalizeIp(value)
	if (!normalized) {
		return true
	}
	return blockedAddresses.check(normalized.address, normalized.family)
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
	const results = await lookup(hostname, { all: true, verbatim: true })
	return results.map((entry) => entry.address)
}

async function resolveHostWithTimeout(
	resolveHost: HostResolver,
	hostname: string,
	timeoutMs: number,
): Promise<string[]> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			resolveHost(hostname),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("DNS lookup timed out")), timeoutMs)
			}),
		])
	} finally {
		if (timer) {
			clearTimeout(timer)
		}
	}
}

async function validateHost(
	hostname: string,
	resolveHost: HostResolver,
	timeoutMs: number,
): Promise<string | null> {
	const bare =
		hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname

	if (normalizeIp(bare)) {
		return isBlockedIp(bare) ? "Private network not allowed" : null
	}

	let addresses: string[]
	try {
		addresses = await resolveHostWithTimeout(resolveHost, bare, timeoutMs)
	} catch {
		return "DNS lookup failed"
	}

	if (addresses.length === 0) {
		return "DNS lookup failed"
	}
	if (addresses.some((address) => isBlockedIp(address))) {
		return "Private network not allowed"
	}
	return null
}

export async function checkUrl(
	url: string,
	timeoutMs: number,
	options: CheckUrlOptions = {},
): Promise<CheckResult> {
	let parsed: URL
	try {
		parsed = new URL(url)
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return { up: false, error: `Unsupported protocol: ${parsed.protocol}` }
		}
	} catch {
		return { up: false, error: "Invalid URL" }
	}

	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), timeoutMs)
	const deadline = Date.now() + timeoutMs

	try {
		if (!options.allowPrivateHosts) {
			const remaining = Math.max(1, deadline - Date.now())
			const hostError = await validateHost(
				parsed.hostname,
				options.resolveHost ?? defaultResolveHost,
				remaining,
			)
			if (hostError) {
				return { up: false, error: hostError }
			}
		}

		const start = Date.now()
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
		const message = err instanceof Error ? err.message : String(err)
		const truncated = message.length > 200 ? message.slice(0, 200) : message
		return { up: false, error: truncated }
	} finally {
		clearTimeout(timeout)
	}
}

import { afterEach, describe, expect, it, vi } from "vitest"
import { acquireLock, releaseLock, type LockStore } from "./lock"

class MemoryStore implements LockStore {
	private entries = new Map<string, { data: unknown; etag: string }>()
	private sequence = 0

	async getWithMetadata(key: string): Promise<{ data: unknown; etag?: string } | null> {
		const entry = this.entries.get(key)
		if (!entry) {
			return null
		}
		return { data: structuredClone(entry.data), etag: entry.etag }
	}

	async setJSON(
		key: string,
		data: unknown,
		options: { onlyIfNew: true } | { onlyIfMatch: string },
	): Promise<{ modified: boolean; etag?: string }> {
		const existing = this.entries.get(key)
		if ("onlyIfNew" in options) {
			if (existing) {
				return { modified: false }
			}
		} else if (!existing || existing.etag !== options.onlyIfMatch) {
			return { modified: false }
		}
		const etag = `etag-${++this.sequence}`
		this.entries.set(key, { data: structuredClone(data), etag })
		return { modified: true, etag }
	}
}

describe("acquireLock", () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it("allows only one lock holder at a time", async () => {
		const store = new MemoryStore()
		const first = await acquireLock(store)
		expect(first).not.toBeNull()
		expect(await acquireLock(store)).toBeNull()
		await releaseLock(store, first!)
		const next = await acquireLock(store)
		expect(next).not.toBeNull()
		await releaseLock(store, next!)
	})

	it("allows only one winner among concurrent acquisitions", async () => {
		const store = new MemoryStore()
		const results = await Promise.all([acquireLock(store), acquireLock(store)])
		expect(results.filter((result) => result !== null)).toHaveLength(1)
	})

	it("allows takeover after expiry and prevents the old holder from releasing it", async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
		const store = new MemoryStore()
		const first = await acquireLock(store)
		expect(first).not.toBeNull()

		vi.advanceTimersByTime(121_000)
		const second = await acquireLock(store)
		expect(second).not.toBeNull()

		await releaseLock(store, first!)
		expect(await acquireLock(store)).toBeNull()

		await releaseLock(store, second!)
		expect(await acquireLock(store)).not.toBeNull()
	})
})

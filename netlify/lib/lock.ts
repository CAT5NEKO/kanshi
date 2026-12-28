import { randomUUID } from "node:crypto"

const LOCK_KEY = "lock"
const LOCK_TTL_MS = 120_000

interface LockEntry {
	token: string
	expires_at: number
}

export interface LockHandle {
	token: string
	etag: string
}

export interface LockStore {
	getWithMetadata(
		key: string,
		options: { consistency: "strong"; type: "json" },
	): Promise<{ data: unknown; etag?: string } | null>
	setJSON(
		key: string,
		data: unknown,
		options: { onlyIfNew: true } | { onlyIfMatch: string },
	): Promise<{ modified: boolean; etag?: string }>
}

function isLockEntry(value: unknown): value is LockEntry {
	if (!value || typeof value !== "object") {
		return false
	}
	const entry = value as Record<string, unknown>
	return typeof entry.token === "string" && typeof entry.expires_at === "number"
}

export async function acquireLock(store: LockStore): Promise<LockHandle | null> {
	const token = randomUUID()
	const now = Date.now()
	const existing = await store.getWithMetadata(LOCK_KEY, {
		consistency: "strong",
		type: "json",
	})

	if (!existing) {
		const result = await store.setJSON(
			LOCK_KEY,
			{ token, expires_at: now + LOCK_TTL_MS },
			{ onlyIfNew: true },
		)
		if (result.modified && result.etag) {
			return { token, etag: result.etag }
		}
		return null
	}

	if (isLockEntry(existing.data) && existing.data.expires_at > now) {
		return null
	}
	if (!existing.etag) {
		return null
	}

	const result = await store.setJSON(
		LOCK_KEY,
		{ token, expires_at: now + LOCK_TTL_MS },
		{ onlyIfMatch: existing.etag },
	)
	if (result.modified && result.etag) {
		return { token, etag: result.etag }
	}
	return null
}

export async function releaseLock(store: LockStore, handle: LockHandle): Promise<void> {
	await store.setJSON(
		LOCK_KEY,
		{ token: handle.token, expires_at: 0 },
		{ onlyIfMatch: handle.etag },
	)
}

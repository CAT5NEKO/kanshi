export interface MonitorConfig {
	name: string
	url: string
}

export function parseMonitorConfigs(json: string): MonitorConfig[] {
	const raw = JSON.parse(json)
	if (!Array.isArray(raw)) {
		throw new Error("MONITORS must be a JSON array")
	}
	const seen = new Set<string>()
	return raw.map((item): MonitorConfig => {
		if (typeof item !== "object" || item === null) {
			throw new Error("Each monitor must have name and url strings")
		}
		const record = item as Record<string, unknown>
		if (typeof record.name !== "string" || typeof record.url !== "string") {
			throw new Error("Each monitor must have name and url strings")
		}
		const name = record.name
		const url = record.url
		if (name.trim().length === 0 || url.trim().length === 0) {
			throw new Error("Each monitor must have non-empty name and url")
		}
		if (name.includes("/")) {
			throw new Error(`Monitor name must not contain '/': ${name}`)
		}
		if (seen.has(name)) {
			throw new Error(`Duplicate monitor name: ${name}`)
		}
		seen.add(name)
		return { name, url }
	})
}

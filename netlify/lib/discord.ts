export async function sendDiscord(
	webhookUrl: string,
	content: string,
	timeoutMs = 10_000,
): Promise<boolean> {
	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), timeoutMs)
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

import { useEffect, useRef, useState } from "react"

export interface PolledResource<T> {
	data: T
	error: string | null
}

interface ResourceState<T> {
	key: string
	data: T
	error: string | null
}

export function usePolledResource<T>(
	initialData: T,
	fetcher: (signal: AbortSignal) => Promise<T>,
	ms: number,
	key: string,
): PolledResource<T> {
	const [state, setState] = useState<ResourceState<T>>({
		key,
		data: initialData,
		error: null,
	})
	const fetcherRef = useRef(fetcher)

	if (state.key !== key) {
		setState({ key, data: initialData, error: null })
	}

	useEffect(() => {
		fetcherRef.current = fetcher
	}, [fetcher])

	useEffect(() => {
		let cancelled = false
		let inFlight = false
		let controller: AbortController | null = null
		let lastAttemptAt = 0
		const cooldownMs = Math.min(ms, 1000)

		const refresh = async () => {
			const now = Date.now()
			if (
				cancelled ||
				inFlight ||
				document.visibilityState !== "visible" ||
				now - lastAttemptAt < cooldownMs
			) {
				return
			}
			lastAttemptAt = now
			inFlight = true
			controller = new AbortController()
			try {
				const next = await fetcherRef.current(controller.signal)
				if (!cancelled) {
					setState({ key, data: next, error: null })
				}
			} catch (err) {
				if (!cancelled) {
					const message = err instanceof Error ? err.message : String(err)
					setState((previous) =>
						previous.key === key ? { ...previous, error: message } : previous,
					)
				}
			} finally {
				inFlight = false
				controller = null
			}
		}

		const id = setInterval(() => {
			void refresh()
		}, ms)
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				void refresh()
			}
		}
		document.addEventListener("visibilitychange", onVisibilityChange)
		return () => {
			cancelled = true
			controller?.abort()
			clearInterval(id)
			document.removeEventListener("visibilitychange", onVisibilityChange)
		}
	}, [key, ms])

	return { data: state.data, error: state.error }
}

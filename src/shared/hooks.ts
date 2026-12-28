import { useEffect, useRef, useState } from "react"

export interface PolledResource<T> {
	data: T
	error: string | null
}

export function usePolledResource<T>(
	initialData: T,
	fetcher: () => Promise<T>,
	ms: number,
): PolledResource<T> {
	const [data, setData] = useState<T>(initialData)
	const [error, setError] = useState<string | null>(null)
	const fetcherRef = useRef(fetcher)

	useEffect(() => {
		fetcherRef.current = fetcher
	}, [fetcher])

	useEffect(() => {
		setData(initialData)
		setError(null)
	}, [initialData])

	useEffect(() => {
		let cancelled = false
		let inFlight = false

		const refresh = async () => {
			if (cancelled || inFlight || document.visibilityState !== "visible") {
				return
			}
			inFlight = true
			try {
				const next = await fetcherRef.current()
				if (!cancelled) {
					setData(next)
					setError(null)
				}
			} catch (err) {
				if (!cancelled) {
					const message = err instanceof Error ? err.message : String(err)
					setError(message)
				}
			} finally {
				inFlight = false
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
			clearInterval(id)
			document.removeEventListener("visibilitychange", onVisibilityChange)
		}
	}, [ms])

	return { data, error }
}

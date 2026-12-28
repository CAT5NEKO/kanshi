import { useEffect } from "react"
import { useRouter } from "@tanstack/react-router"

export function usePolling(ms: number) {
	const router = useRouter()

	useEffect(() => {
		const refresh = () => {
			if (document.visibilityState === "visible") {
				router.invalidate()
			}
		}
		const id = setInterval(refresh, ms)
		document.addEventListener("visibilitychange", refresh)
		return () => {
			clearInterval(id)
			document.removeEventListener("visibilitychange", refresh)
		}
	}, [ms, router])
}

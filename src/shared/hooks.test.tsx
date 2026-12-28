import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { usePolledResource } from "./hooks"

interface Data {
	value: number
}

function setVisibility(state: "visible" | "hidden") {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		value: state,
	})
	document.dispatchEvent(new Event("visibilitychange"))
}

describe("usePolledResource", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		setVisibility("visible")
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("updates data after a successful poll", async () => {
		const initial = { value: 1 }
		const fetcher = vi.fn<() => Promise<Data>>().mockResolvedValue({ value: 2 })
		const { result } = renderHook(() => usePolledResource(initial, fetcher, 1000, "dashboard"))

		expect(result.current.data.value).toBe(1)
		expect(result.current.error).toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})

		expect(fetcher).toHaveBeenCalledTimes(1)
		expect(result.current.data.value).toBe(2)
		expect(result.current.error).toBeNull()
	})

	it("keeps previous data when polling fails and clears the error on recovery", async () => {
		const initial = { value: 0 }
		let attempt = 0
		const fetcher = vi.fn(async (): Promise<Data> => {
			attempt++
			if (attempt === 2) {
				throw new Error("network down")
			}
			return { value: attempt + 1 }
		})
		const { result } = renderHook(() => usePolledResource(initial, fetcher, 1000, "dashboard"))

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(result.current.data.value).toBe(2)
		expect(result.current.error).toBeNull()

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(result.current.data.value).toBe(2)
		expect(result.current.error).toBe("network down")

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(result.current.data.value).toBe(4)
		expect(result.current.error).toBeNull()
	})

	it("does not poll while the document is hidden and refreshes when visible", async () => {
		const initial = { value: 1 }
		const fetcher = vi.fn<() => Promise<Data>>().mockResolvedValue({ value: 5 })
		const { result } = renderHook(() => usePolledResource(initial, fetcher, 1000, "dashboard"))

		setVisibility("hidden")
		await act(async () => {
			await vi.advanceTimersByTimeAsync(3000)
		})
		expect(fetcher).not.toHaveBeenCalled()

		await act(async () => {
			setVisibility("visible")
			await Promise.resolve()
		})
		expect(fetcher).toHaveBeenCalledTimes(1)
		expect(result.current.data.value).toBe(5)
	})

	it("does not start overlapping requests", async () => {
		const initial = { value: 1 }
		let resolveRequest: ((value: Data) => void) | undefined
		const fetcher = vi.fn(
			() =>
				new Promise<Data>((resolve) => {
					resolveRequest = resolve
				}),
		)
		const { result } = renderHook(() => usePolledResource(initial, fetcher, 1000, "dashboard"))

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2000)
		})
		expect(fetcher).toHaveBeenCalledTimes(1)

		await act(async () => {
			resolveRequest?.({ value: 9 })
			await Promise.resolve()
		})
		expect(result.current.data.value).toBe(9)
	})

	it("resets state when the resource key changes", async () => {
		const fetcher = vi.fn<() => Promise<Data>>().mockResolvedValue({ value: 100 })
		const { result, rerender } = renderHook(
			({ initialData, key }) => usePolledResource(initialData, fetcher, 1000, key),
			{
				initialProps: {
					initialData: { value: 1 },
					key: "first",
				},
			},
		)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(result.current.data.value).toBe(100)

		rerender({ initialData: { value: 7 }, key: "second" })
		expect(result.current.data.value).toBe(7)
		expect(result.current.error).toBeNull()
	})

	it("does not loop when initial data is a new object with the same key", () => {
		let renders = 0
		const fetcher = vi.fn<() => Promise<Data>>().mockResolvedValue({ value: 2 })
		const { result } = renderHook(() => {
			renders++
			return usePolledResource({ value: 1 }, fetcher, 1000, "stable")
		})
		expect(result.current.data.value).toBe(1)
		expect(renders).toBeLessThanOrEqual(2)
	})

	it("aborts an in-flight request and ignores stale results when the key changes", async () => {
		let resolveOld: ((value: Data) => void) | undefined
		let oldSignal: AbortSignal | undefined
		const oldFetcher = (signal: AbortSignal) => {
			oldSignal = signal
			return new Promise<Data>((resolve) => {
				resolveOld = resolve
			})
		}
		const newFetcher = vi.fn(async (): Promise<Data> => ({ value: 3 }))
		const { result, rerender } = renderHook(
			({ initialData, fetcher, key }) => usePolledResource(initialData, fetcher, 1000, key),
			{
				initialProps: {
					initialData: { value: 1 },
					fetcher: oldFetcher,
					key: "first",
				},
			},
		)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(oldSignal).toBeDefined()
		expect(oldSignal?.aborted).toBe(false)

		rerender({ initialData: { value: 2 }, fetcher: newFetcher, key: "second" })
		expect(oldSignal?.aborted).toBe(true)
		expect(result.current.data.value).toBe(2)

		await act(async () => {
			resolveOld?.({ value: 99 })
			await Promise.resolve()
		})
		expect(result.current.data.value).toBe(2)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
		})
		expect(newFetcher).toHaveBeenCalledTimes(1)
		expect(result.current.data.value).toBe(3)
	})

	it("throttles refreshes triggered by rapid visibility changes", async () => {
		const initial = { value: 1 }
		const fetcher = vi.fn<() => Promise<Data>>().mockResolvedValue({ value: 2 })
		renderHook(() => usePolledResource(initial, fetcher, 60_000, "dashboard"))

		await act(async () => {
			setVisibility("hidden")
			setVisibility("visible")
			await Promise.resolve()
		})
		expect(fetcher).toHaveBeenCalledTimes(1)

		await act(async () => {
			setVisibility("hidden")
			setVisibility("visible")
			await Promise.resolve()
		})
		expect(fetcher).toHaveBeenCalledTimes(1)

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000)
			setVisibility("hidden")
			setVisibility("visible")
			await Promise.resolve()
		})
		expect(fetcher).toHaveBeenCalledTimes(2)
	})
})

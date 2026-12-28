import { describe, expect, it } from "vitest"
import {
	calculateUptime,
	createMonitorState,
	evaluateCheck,
	type HeartbeatEntry,
	type MonitorState,
} from "./monitor"

const NOW = "2026-01-01T00:00:00.000Z"

function down(state: MonitorState, failures = 1): MonitorState {
	let current = state
	for (let i = 0; i < failures; i++) {
		const evaluation = evaluateCheck(
			current,
			{ up: false, status_code: 503, error: "HTTP 503" },
			NOW,
			5,
			true,
		)
		current = evaluation.nextState
		if (evaluation.notification?.kind === "down") {
			current.notification_sent = true
		}
	}
	return current
}

describe("evaluateCheck", () => {
	it("keeps monitoring up state without notification", () => {
		const state = createMonitorState("Example", "https://example.com")
		const evaluation = evaluateCheck(
			state,
			{ up: true, status_code: 200, response_time_ms: 42 },
			NOW,
			5,
			true,
		)

		expect(evaluation.notification).toBeNull()
		expect(evaluation.nextState.status).toBe("up")
		expect(evaluation.nextState.consecutive_failures).toBe(0)
		expect(evaluation.nextState.response_time_ms).toBe(42)
		expect(evaluation.nextState.last_checked_at).toBe(NOW)
		expect(evaluation.nextState.prev_status).toBe("unknown")
		expect(state.status).toBe("unknown")
	})

	it("does not notify before reaching the failure threshold", () => {
		let state = createMonitorState("Example", "https://example.com")
		for (let i = 1; i <= 4; i++) {
			const evaluation = evaluateCheck(
				state,
				{ up: false, status_code: 500 },
				NOW,
				5,
				true,
			)
			expect(evaluation.notification).toBeNull()
			expect(evaluation.nextState.consecutive_failures).toBe(i)
			expect(evaluation.nextState.status).toBe("down")
			state = evaluation.nextState
		}
	})

	it("notifies exactly once on the threshold and not again while down", () => {
		let state = createMonitorState("Example", "https://example.com")
		state = down(state, 4)
		expect(state.notification_sent).toBe(false)

		const threshold = evaluateCheck(state, { up: false, status_code: 503 }, NOW, 5, true)
		expect(threshold.notification).toEqual({
			kind: "down",
			content: "Example is DOWN (5 failures)\nhttps://example.com",
		})
		expect(threshold.nextState.consecutive_failures).toBe(5)

		threshold.nextState.notification_sent = true
		const after = evaluateCheck(
			threshold.nextState,
			{ up: false, status_code: 503 },
			NOW,
			5,
			true,
		)
		expect(after.notification).toBeNull()
		expect(after.nextState.consecutive_failures).toBe(6)
	})

	it("notifies recovery only after a down notification was sent", () => {
		const base = createMonitorState("Example", "https://example.com")
		const downState = down(base, 5)
		expect(downState.notification_sent).toBe(true)

		const recovery = evaluateCheck(
			downState,
			{ up: true, status_code: 200 },
			NOW,
			5,
			true,
		)
		expect(recovery.notification).toEqual({
			kind: "up",
			content: "Example is back UP\nhttps://example.com",
		})
		expect(recovery.nextState.notification_sent).toBe(false)
		expect(recovery.nextState.consecutive_failures).toBe(0)
		expect(recovery.nextState.status).toBe("up")
		expect(recovery.nextState.prev_status).toBe("down")
	})

	it("does not notify recovery when no down notification was sent", () => {
		let state = createMonitorState("Example", "https://example.com")
		state = down(state, 2)
		const recovery = evaluateCheck(
			state,
			{ up: true, status_code: 200 },
			NOW,
			5,
			true,
		)
		expect(recovery.notification).toBeNull()
		expect(recovery.nextState.status).toBe("up")
	})

	it("does not create notifications without a webhook", () => {
		let state = createMonitorState("Example", "https://example.com")
		for (let i = 0; i < 5; i++) {
			const evaluation = evaluateCheck(
				state,
				{ up: false, status_code: 503 },
				NOW,
				5,
				false,
			)
			expect(evaluation.notification).toBeNull()
			state = evaluation.nextState
		}
		expect(state.consecutive_failures).toBe(5)
	})
})

describe("calculateUptime", () => {
	it("returns 100 for an empty history", () => {
		expect(calculateUptime([])).toBe(100)
	})

	it("calculates and rounds the uptime percentage", () => {
		const heartbeats: HeartbeatEntry[] = [
			{
				status: "up",
				status_code: 200,
				response_time_ms: 10,
				error: null,
				checked_at: NOW,
			},
			{
				status: "up",
				status_code: 200,
				response_time_ms: 20,
				error: null,
				checked_at: NOW,
			},
			{
				status: "down",
				status_code: 503,
				response_time_ms: 30,
				error: "HTTP 503",
				checked_at: NOW,
			},
		]
		expect(calculateUptime(heartbeats)).toBe(66.67)
	})
})

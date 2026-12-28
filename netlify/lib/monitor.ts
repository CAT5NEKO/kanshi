export type MonitorStatus = "up" | "down" | "unknown"

export interface MonitorState {
	name: string
	url: string
	status: MonitorStatus
	last_checked_at: string | null
	response_time_ms: number | null
	uptime_pct: number
	consecutive_failures: number
	notification_sent: boolean
	prev_status: MonitorStatus
}

export interface HeartbeatEntry {
	status: MonitorStatus
	status_code: number | null
	response_time_ms: number | null
	error: string | null
	checked_at: string
}

export interface AllState {
	monitors: Record<string, MonitorState>
	last_checked_at: string | null
}

export interface AllHeartbeats {
	[name: string]: HeartbeatEntry[]
}

export interface ResponseDiagnostics {
	method: string
	status_code: number
	headers: Record<string, string>
	body: string
}

export interface CheckResult {
	up: boolean
	status_code?: number
	response_time_ms?: number
	error?: string
	diagnostics?: ResponseDiagnostics
}

export interface Notification {
	kind: "up" | "down"
	content: string
}

export interface CheckEvaluation {
	nextState: MonitorState
	notification: Notification | null
}

export function createMonitorState(name: string, url: string): MonitorState {
	return {
		name,
		url,
		status: "unknown",
		last_checked_at: null,
		response_time_ms: null,
		uptime_pct: 100,
		consecutive_failures: 0,
		notification_sent: false,
		prev_status: "unknown",
	}
}

export function evaluateCheck(
	state: MonitorState,
	result: CheckResult,
	now: string,
	notifyAfter: number,
	hasWebhook: boolean,
): CheckEvaluation {
	const prevStatus = state.status
	const nextState: MonitorState = {
		...state,
		last_checked_at: now,
		response_time_ms: result.response_time_ms ?? null,
		prev_status: prevStatus,
	}
	let notification: Notification | null = null

	if (result.up) {
		nextState.status = "up"
		nextState.consecutive_failures = 0
		if (hasWebhook && prevStatus === "down" && state.notification_sent) {
			notification = {
				kind: "up",
				content: `${state.name} is back UP\n${state.url}`,
			}
		}
		nextState.notification_sent = false
	} else {
		nextState.status = "down"
		nextState.consecutive_failures = state.consecutive_failures + 1
		if (
			hasWebhook &&
			nextState.consecutive_failures >= notifyAfter &&
			!state.notification_sent
		) {
			notification = {
				kind: "down",
				content: `${state.name} is DOWN (${nextState.consecutive_failures} failures)\n${state.url}`,
			}
		}
	}

	return { nextState, notification }
}

export function calculateUptime(heartbeats: HeartbeatEntry[]): number {
	if (heartbeats.length === 0) {
		return 100
	}
	const upCount = heartbeats.filter((heartbeat) => heartbeat.status === "up").length
	return Math.round((upCount / heartbeats.length) * 100 * 100) / 100
}

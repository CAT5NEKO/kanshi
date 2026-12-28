import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts"
import type { HeartbeatEntry, MonitorStatus } from "@/shared/api"

interface TimelineDatum {
	time: string
	fullTime: string
	ms: number
	responseTime: number | null
	status: MonitorStatus
	statusCode: number | null
	error: string | null
}

const STATUS_FILLS: Record<MonitorStatus, string> = {
	up: "#22c55e",
	down: "#ef4444",
	unknown: "#9ca3af",
}

export function HeartbeatTimeline({ heartbeats }: { heartbeats: HeartbeatEntry[] }) {
	const data: TimelineDatum[] = heartbeats.slice(-50).map((h) => ({
		time: new Date(h.checked_at).toLocaleTimeString(),
		fullTime: new Date(h.checked_at).toLocaleString(),
		ms: h.response_time_ms ?? 0,
		responseTime: h.response_time_ms,
		status: h.status,
		statusCode: h.status_code,
		error: h.error,
	}))

	if (data.length === 0) {
		return (
			<div style={{ padding: "20px 0", color: "#6b7280", fontSize: "14px" }}>
				No heartbeat data available yet.
			</div>
		)
	}

	return (
		<div>
			<h3 style={{ fontSize: "18px", fontWeight: 600, marginBottom: "12px" }}>
				Heartbeats (last {data.length})
			</h3>
			<ResponsiveContainer width="100%" height={200}>
				<BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
					<XAxis dataKey="time" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
					<YAxis tick={{ fontSize: 10 }} unit="ms" width={50} />
					<Tooltip content={<TimelineTooltip />} />
					<Bar dataKey="ms" radius={[2, 2, 0, 0]} minPointSize={2}>
						{data.map((entry, i) => (
							<Cell key={i} fill={STATUS_FILLS[entry.status]} />
						))}
					</Bar>
				</BarChart>
			</ResponsiveContainer>
		</div>
	)
}

function TimelineTooltip({
	active,
	payload,
}: {
	active?: boolean
	payload?: Array<{ payload: TimelineDatum }>
}) {
	if (!active || !payload || payload.length === 0) {
		return null
	}

	const datum = payload[0].payload

	return (
		<div
			style={{
				padding: "8px 10px",
				borderRadius: 6,
				border: "1px solid #e5e7eb",
				background: "#ffffff",
				fontSize: 12,
				boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
			}}
		>
			<div style={{ fontWeight: 600, marginBottom: 4 }}>{datum.fullTime}</div>
			<div>Status: {datum.status.toUpperCase()}</div>
			{datum.statusCode != null && <div>HTTP: {datum.statusCode}</div>}
			{datum.responseTime != null && <div>Response: {datum.responseTime}ms</div>}
			{datum.error && <div>{datum.error}</div>}
		</div>
	)
}

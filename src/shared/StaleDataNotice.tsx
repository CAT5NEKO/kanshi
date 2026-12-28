export function StaleDataNotice({ error }: { error: string | null }) {
	if (!error) {
		return null
	}

	return (
		<div
			role="status"
			style={{
				padding: "8px 12px",
				marginBottom: "12px",
				borderRadius: 6,
				border: "1px solid #fcd34d",
				background: "#fffbeb",
				color: "#92400e",
				fontSize: 13,
			}}
		>
			Failed to refresh. Showing the last successful data.
			<span style={{ marginLeft: 8, color: "#b45309" }}>{error}</span>
		</div>
	)
}

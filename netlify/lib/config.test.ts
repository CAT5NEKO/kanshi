import { describe, expect, it } from "vitest"
import { parseMonitorConfigs } from "./config"

describe("parseMonitorConfigs", () => {
	it("parses a valid monitor array", () => {
		const monitors = parseMonitorConfigs(
			'[{"name":"Google","url":"https://www.google.com"},{"name":"GitHub","url":"https://github.com"}]',
		)
		expect(monitors).toEqual([
			{ name: "Google", url: "https://www.google.com" },
			{ name: "GitHub", url: "https://github.com" },
		])
	})

	it("rejects non-array values", () => {
		expect(() => parseMonitorConfigs('{"name":"Google"}')).toThrow(
			"MONITORS must be a JSON array",
		)
	})

	it("rejects non-object entries", () => {
		expect(() => parseMonitorConfigs('["https://example.com"]')).toThrow(
			"Each monitor must have name and url strings",
		)
		expect(() => parseMonitorConfigs("[null]")).toThrow(
			"Each monitor must have name and url strings",
		)
	})

	it("rejects non-string fields", () => {
		expect(() => parseMonitorConfigs('[{"name":"A","url":123}]')).toThrow(
			"Each monitor must have name and url strings",
		)
	})

	it("rejects empty fields", () => {
		expect(() => parseMonitorConfigs('[{"name":" ","url":"https://example.com"}]')).toThrow(
			"Each monitor must have non-empty name and url",
		)
		expect(() => parseMonitorConfigs('[{"name":"A","url":""}]')).toThrow(
			"Each monitor must have non-empty name and url",
		)
	})

	it("rejects names containing a slash", () => {
		expect(() =>
			parseMonitorConfigs('[{"name":"API/Web","url":"https://example.com"}]'),
		).toThrow("Monitor name must not contain '/': API/Web")
	})

	it("rejects duplicate names", () => {
		expect(() =>
			parseMonitorConfigs(
				'[{"name":"A","url":"https://example.com"},{"name":"A","url":"https://example.org"}]',
			),
		).toThrow("Duplicate monitor name: A")
	})
})

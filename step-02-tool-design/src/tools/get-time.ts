import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"IANA timezone name, for example \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out for UTC.",
		),
});

const outputSchema = z.object({
	timezone: z.string().describe("The IANA timezone the time is shown in."),
	iso: z.string().describe("The current instant in ISO 8601 format, in UTC."),
	local: z.string().describe("The current date and time in that timezone, written for people."),
});

// Intl throws a RangeError for a timezone it doesn't know, so this is our check.
function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export function registerGetTime(server: McpServer): void {
	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, in UTC or in a given IANA timezone. Use this when the user asks what time or date it is, anywhere in the world. Convert a city or country to its IANA timezone first (Lahore is \"Asia/Karachi\").",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ timezone }) => {
			const timeZone = timezone ?? "UTC";

			// A clear, recoverable error: the model can read the hint and retry.
			if (!isValidTimeZone(timeZone)) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${timeZone}" is not a known IANA timezone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
						},
					],
				};
			}

			const now = new Date();
			const local = new Intl.DateTimeFormat("en-GB", {
				timeZone,
				dateStyle: "full",
				timeStyle: "long",
			}).format(now);
			const output = { timezone: timeZone, iso: now.toISOString(), local };

			return {
				content: [{ type: "text", text: `It is ${local} (${timeZone}).` }],
				structuredContent: output,
			};
		},
	);
}

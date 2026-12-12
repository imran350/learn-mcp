import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema gives the TypeScript type, the runtime check and the JSON
// Schema the model sees in tools/list.
const inputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The name of the person to greet, for example \"Ayesha\"."),
});

const outputSchema = z.object({
	greeting: z.string().describe("The greeting text, ready to show the user."),
});

export function registerGreet(server: McpServer): void {
	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Say hello to a person by name. Use this when the user asks you to greet, welcome or say hi to someone. Not for questions about the time or date.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ name }) => {
			const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
			return {
				content: [{ type: "text", text: output.greeting }],
				structuredContent: output,
			};
		},
	);
}

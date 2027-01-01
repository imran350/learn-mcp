import { type App, type McpUiHostContext, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import type { z } from "zod";
import { readResult, type View } from "./read-result.ts";

export interface ToolView<T> {
	/** The connection to the app that shows this page. Null until it is ready. */
	app: App | null;
	view: View<T>;
	/** What the tool was asked for. Empty until the app says so. */
	input: Record<string, unknown>;
	/** What the app says about itself, such as its theme and safe areas. Every field may be missing. */
	context: McpUiHostContext;
}

/**
 * Connects the page to the app around it (Claude, ChatGPT or another) and follows
 * the result of the tool call that opened it. It uses only the MCP Apps standard.
 */
export function useToolView<T>(name: string, schema: z.ZodType<T>): ToolView<T> {
	const [view, setView] = useState<View<T>>({ state: "loading" });
	const [input, setInput] = useState<Record<string, unknown>>({});
	const [changes, setChanges] = useState<McpUiHostContext>({});

	const { app, error } = useApp({
		appInfo: { name, version: "0.9.0" },
		capabilities: {},
		// Set before connecting, because the result may arrive right after it.
		onAppCreated: (created) => {
			created.addEventListener("toolinput", (call) => setInput(call.arguments ?? {}));
			created.addEventListener("toolresult", (result) => setView(readResult(schema, result)));
			created.addEventListener("toolcancelled", () => setView({ state: "cancelled" }));
			created.addEventListener("hostcontextchanged", (changed) => setChanges((before) => ({ ...before, ...changed })));
		},
	});
	const first = app?.getHostContext();
	// The app's colours, fonts and light or dark theme. styles.css has our own for an app that sends none.
	useHostStyles(app, first);

	return { app, view: error ? { state: "failed" } : view, input, context: { ...first, ...changes } };
}

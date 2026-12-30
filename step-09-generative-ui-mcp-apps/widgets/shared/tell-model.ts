import type { App } from "@modelcontextprotocol/ext-apps";

/**
 * Tells the model what happened in the page, without a message in the chat. Each
 * call replaces the one before. Not every app offers this, and the page works
 * without it, so a failure needs no message.
 */
export function tellModel(app: App, text: string): void {
	if (!app.getHostCapabilities()?.updateModelContext) return;
	app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
}

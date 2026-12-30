import { AppBridge, type McpUiHostContext, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { WIDGETS, type WidgetName } from "../../src/widgets/names.ts";
import { SAMPLES } from "./samples.ts";

/**
 * npm run widgets:preview
 *
 * A small stand-in for Claude or ChatGPT, on this computer only. It shows a
 * BUILT page in a sandbox with the standard's strictest rules, hands it made-up
 * results, and lists what the page sends back. It is never deployed.
 *
 * It can't show what a real app does differently, so test there too.
 */

const STATES = ["full", "started at a later page", "empty", "loading", "failed", "cancelled", "wrong shape", "calls fail"] as const;

const PAGES = import.meta.glob<string>("../../dist/widgets/*.html", { query: "?raw", import: "default", eager: true });

// The standard's default when a page declares no outside address, as ours don't.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'";

// Loud on purpose, so you can see at once whether a widget uses the app's colours.
const APP_COLOURS: NonNullable<McpUiHostContext["styles"]>["variables"] = {
	"--color-text-primary": "light-dark(#3b0764, #f3e8ff)",
	"--color-text-secondary": "light-dark(#7e22ce, #d8b4fe)",
	"--color-background-secondary": "light-dark(#f3e8ff, #4c1d95)",
	"--color-border-tertiary": "light-dark(#d8b4fe, #7e22ce)",
	"--font-sans": "Georgia, serif",
} as NonNullable<McpUiHostContext["styles"]>["variables"];

const byId = (id: string): HTMLElement => {
	const element = document.getElementById(id);
	if (!element) throw new Error(`No element with id "${id}".`);
	return element;
};
const controls = byId("controls") as HTMLFormElement;
const stage = byId("stage");
const log = byId("log");

const say = (what: string, details?: unknown) => {
	log.textContent += `${what}${details === undefined ? "" : ` ${JSON.stringify(details)}`}\n`;
};

function resultFor(widget: WidgetName, state: string): CallToolResult | undefined {
	const sample = SAMPLES[widget];
	if (["full", "started at a later page", "calls fail"].includes(state)) return sample.full;
	if (state === "empty") return sample.empty;
	if (state === "failed") return { isError: true, content: [{ type: "text", text: "The tool could not reach the database." }] };
	if (state === "wrong shape") return { content: [{ type: "text", text: "An older answer." }], structuredContent: { rows: [] } };
	return undefined;
}

let bridge: AppBridge | undefined;

async function show(): Promise<void> {
	const chosen = new FormData(controls);
	const widget = chosen.get("widget") as WidgetName;
	const state = String(chosen.get("state"));
	const theme = chosen.has("dark") ? "dark" : "light";
	document.body.classList.toggle("dark", theme === "dark");
	stage.classList.toggle("phone", chosen.has("phone"));
	log.textContent = "";
	await bridge?.close();

	const frame = document.createElement("iframe");
	frame.title = widget;
	// Without allow-same-origin the page can't touch this one, as in a real app.
	frame.setAttribute("sandbox", "allow-scripts");
	stage.replaceChildren(frame);
	const inside = frame.contentWindow;
	if (!inside) throw new Error("The frame has no window.");

	const current = new AppBridge(
		null,
		{ name: "Widget test page", version: "1.0.0" },
		{ serverTools: {}, updateModelContext: { text: {} }, message: { text: {} }, openLinks: {} },
		{ hostContext: { theme, locale: "en-GB", displayMode: "inline", ...(chosen.has("colours") ? { styles: { variables: APP_COLOURS } } : {}) } },
	);
	bridge = current;
	current.onsizechange = ({ height }) => {
		if (height !== undefined) frame.style.height = `${height}px`;
	};
	current.oninitialized = async () => {
		say("connected", current.getAppVersion());
		await current.sendToolInput({ arguments: state === "started at a later page" ? SAMPLES[widget].laterInput : SAMPLES[widget].input });
		const result = resultFor(widget, state);
		if (result) await current.sendToolResult(result);
		if (state === "cancelled") await current.sendToolCancelled({ reason: "The user stopped it." });
	};
	current.oncalltool = async ({ name, arguments: args = {} }) => {
		say(`calls ${name}`, args);
		// Long enough to see what the widget shows meanwhile.
		await new Promise((resolve) => setTimeout(resolve, 600));
		if (state === "calls fail") return resultFor(widget, "failed") as CallToolResult;
		return SAMPLES[widget].onCall(name, args);
	};
	current.onupdatemodelcontext = async (update) => {
		say("tells the model", update);
		return {};
	};
	current.onmessage = async (message) => {
		say("sends a message", message);
		return {};
	};

	await current.connect(new PostMessageTransport(inside, inside));
	const html = PAGES[`../../dist/widgets/${widget}.html`];
	if (!html) throw new Error(`${widget} isn't built. Run npm run build:widgets.`);
	frame.srcdoc = html.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
}

for (const [name, options] of [["widget", WIDGETS], ["state", STATES]] as const) {
	const select = controls.elements.namedItem(name) as HTMLSelectElement;
	select.append(...options.map((option) => new Option(option)));
}
controls.addEventListener("change", () => void show());
await show();

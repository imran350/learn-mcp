import type { App } from "@modelcontextprotocol/ext-apps";
import { type CreatedOrder, createdOrderSchema, NOT_CREATED, type OrderForm, orderFormSchema } from "../../src/tools/results.ts";
import { readResult } from "../shared/read-result.ts";
import type { toNewForm, toOrder } from "./draft.ts";

/** What came of sending the order. */
export type Outcome =
	| { state: "saved"; saved: CreatedOrder }
	/** The server said no, and why. Nothing was saved. */
	| { state: "refused"; reason: string }
	/** No clear answer. The order may be there. */
	| { state: "unknown" };

type Result = Awaited<ReturnType<App["callServerTool"]>>;

export function readOutcome(result: Result): Outcome {
	if (result.isError) {
		const said = result.content.map((part) => (part.type === "text" ? part.text : "")).join(" ").trim();
		return said.startsWith(NOT_CREATED) ? { state: "refused", reason: said.slice(NOT_CREATED.length).trim() } : { state: "unknown" };
	}
	const view = readResult(createdOrderSchema, result);
	return view.state === "ready" ? { state: "saved", saved: view.data } : { state: "unknown" };
}

// The app may first ask the user whether this page may do that, so this waits longer than usual.
const PATIENCE = { timeout: 120_000 };

/**
 * Calls create_order from inside the page. The page has no address, sign-in or
 * network of its own: it asks the app around it (Claude, ChatGPT), which calls
 * the server with the user's own sign-in and hands back the tool's result.
 */
export async function saveOrder(app: App, order: ReturnType<typeof toOrder>): Promise<Outcome> {
	try {
		return readOutcome(await app.callServerTool({ name: "create_order", arguments: order }, PATIENCE));
	} catch {
		// The app said no, the user did, or no answer came. Which of them, nobody can say for sure.
		return { state: "unknown" };
	}
}

/** Gets a new form, with today's prices and a new requestId, for another order. Undefined when that didn't work. */
export async function newForm(app: App, start: ReturnType<typeof toNewForm>): Promise<OrderForm | undefined> {
	try {
		const view = readResult(orderFormSchema, await app.callServerTool({ name: "open_order_form", arguments: start }, PATIENCE));
		return view.state === "ready" ? view.data : undefined;
	} catch {
		return undefined;
	}
}

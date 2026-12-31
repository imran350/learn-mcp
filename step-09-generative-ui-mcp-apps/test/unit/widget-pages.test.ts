import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vitest";
import { createServer, INSTRUCTIONS } from "../../src/server.ts";
import { parseTenantContext } from "../../src/tenant/context.ts";
import { WIDGETS } from "../../src/widgets/names.ts";
import { PAGE_HTML, pageUri } from "../../src/widgets/pages.ts";

// What an app reads to show a widget: the tool's pointer to its page, and the
// page. Asked of the real server over MCP. Only the sign-in is left out, because
// none of this needs a database.

const ctx = parseTenantContext({ orgId: "org-unit", userId: "user-unit", role: "member", tier: "shared", binding: null, clientId: "unit", requestId: "unit-1" });
const handler = createMcpHandler(() => createServer({ ctx, ran: [] }), { route: "/mcp" });

type Reply = { result?: Record<string, unknown>; error?: { code: number; message: string } };
async function ask(method: string, params: Record<string, unknown> = {}): Promise<Reply> {
	const response = await handler.fetch(
		new Request("http://localhost:5173/mcp", {
			method: "POST",
			headers: {
				Host: "localhost:5173",
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": "2026-07-28",
				"Mcp-Method": method,
				...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method,
				params: {
					...params,
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientCapabilities": {},
						"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
					},
				},
			}),
		}),
	);
	return response.json();
}

const HTML = "text/html;profile=mcp-app";

interface Tool {
	name: string;
	description: string;
	inputSchema: { properties?: Record<string, { description?: string }> };
	annotations?: { readOnlyHint?: boolean };
	_meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
}
const listTools = async () => (await ask("tools/list")).result?.tools as Tool[];

describe("the tools with a widget", () => {
	it("leave the saving to create_order, which a page may call as well as the model", async () => {
		const tools = await listTools();
		for (const tool of tools) if (tool._meta?.ui?.resourceUri) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
		expect(tools.find((tool) => tool.name === "create_order")?._meta?.ui).toEqual({ visibility: ["model", "app"] });
	});

	it("point to their page, and every page they point to is listed", async () => {
		const tools = await listTools();
		const pointers = Object.fromEntries(tools.flatMap((tool) => (tool._meta?.ui?.resourceUri ? [[tool.name, tool._meta.ui.resourceUri]] : [])));
		expect(pointers).toEqual({ get_sales_summary: pageUri("sales-chart"), list_orders: pageUri("orders-table"), open_order_form: pageUri("order-form") });

		const { result: pages } = (await ask("resources/list")) as { result: { resources: { uri: string; mimeType: string }[] } };
		expect(pages.resources.map((page) => page.uri).sort()).toEqual(WIDGETS.map((name) => pageUri(name)).sort());
		for (const page of pages.resources) expect(page.mimeType).toBe(HTML);
	});
});

// A model picks a widget by picking its tool, and it reads only these words. Whether
// it then picks well can only be seen in a real chat: NOTES.md has the prompts.
describe("the words a model chooses a widget by", () => {
	const describeTools = async () => new Map((await listTools()).map((tool) => [tool.name, tool.description]));

	it("begin with what the tool shows, and send the other requests to the right tool", async () => {
		const said = await describeTools();
		const begins = (name: string) => said.get(name)?.split(/[.:]/)[0];
		expect(begins("list_orders")).toContain("as a table");
		expect(begins("get_sales_summary")).toContain("as a chart");
		expect(begins("open_order_form")).toContain("a form in the chat");

		expect(said.get("list_orders")).toContain("use get_sales_summary, which draws a chart");
		expect(said.get("get_sales_summary")).toContain("use list_orders, which shows a table");
		expect(said.get("create_order")).toContain("call open_order_form instead");
		// It can answer some of the chart's questions too, but only as text.
		expect(said.get("answer_business_question")).toContain("use get_sales_summary, which draws a chart");
	});

	it("open the form for an order with only a customer, instead of asking or making another form", async () => {
		const form = (await listTools()).find((tool) => tool.name === "open_order_form");
		for (const words of ["I want to record an order for", "even if they said only the customer", "don't ask for products or quantities first", "don't make a form of your own"]) expect(form?.description).toContain(words);
		expect(form?.inputSchema.properties?.customer?.description).toContain("Always send it when they named one");
		expect((await describeTools()).get("create_order")).toContain("don't ask for it in the chat");
	});

	it("are repeated for the server as a whole, short enough for an app that reads only the start", async () => {
		const { result } = await ask("server/discover");
		expect(result?.instructions).toBe(INSTRUCTIONS);
		expect(INSTRUCTIONS.length).toBeLessThanOrEqual(512);
		expect(INSTRUCTIONS).not.toMatch(/claude|chatgpt|openai|anthropic/i);
		const tools = (await listTools()).filter((tool) => tool._meta?.ui?.resourceUri).map((tool) => tool.name);
		expect((INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).sort()).toEqual(tools.sort());
	});

	it("tell it to ask again for one customer's orders, not to pick them from the rows on screen", async () => {
		const listOrders = (await listTools()).find((tool) => tool.name === "list_orders");
		expect(listOrders?.description).toContain("when the user then asks for one customer's orders, or a product's or a period's, call this again with that filter");
		expect(listOrders?.inputSchema.properties?.customer?.description).toContain("Set it whenever the user asks about one customer's orders");
	});

	it("name only tools that exist and no particular app, and stay short", async () => {
		const said = await describeTools();
		for (const [name, description] of said) {
			for (const [mentioned] of description.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) {
				// A table in the database, which describe_schema explains.
				if (mentioned !== "order_items") expect(said.has(mentioned), `${name} mentions ${mentioned}`).toBe(true);
			}
			expect(description, name).not.toMatch(/claude|chatgpt|openai|anthropic/i);
			// Every chat pays for these words, and an app may cut off a long text.
			expect(description.length, name).toBeLessThanOrEqual(1024);
		}
	});
});

describe.each(WIDGETS)("the page of %s", (name) => {
	it("is the built one, may load nothing from elsewhere, and may be cached by anyone", async () => {
		const uri = pageUri(name);
		expect((await ask("resources/read", { uri })).result).toMatchObject({
			contents: [{ uri, mimeType: HTML, text: PAGE_HTML[name], _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } } }],
			ttlMs: 86_400_000,
			cacheScope: "public",
		});
	});

	it("still opens from an older address, which nobody may cache", async () => {
		const uri = pageUri(name, "0123456789ab");
		const { result } = await ask("resources/read", { uri });
		expect(result).toMatchObject({ contents: [{ uri, mimeType: HTML, text: PAGE_HTML[name] }], ttlMs: 0, cacheScope: "private" });
	});

	it("opens from no other address", async () => {
		const wrong = [
			...["", "latest", "org-unit", "0123456789abc", "0123456789AB", "../0123456789ab", "%2e%2e"].map((version) => pageUri(name, version)),
			`${pageUri(name)}?company=org-unit`,
			`ui://elsewhere/${name}.0123456789ab.html`,
			"ui://stockroom/",
		];
		for (const uri of wrong) {
			const { result, error } = await ask("resources/read", { uri });
			expect(result, uri).toBeUndefined();
			expect(error?.code, uri).toBe(-32_602);
		}
	});
});

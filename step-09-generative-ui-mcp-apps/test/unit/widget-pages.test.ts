import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vitest";
import { createServer } from "../../src/server.ts";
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

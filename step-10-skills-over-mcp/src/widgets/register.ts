import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { WIDGETS, type WidgetName } from "./names.ts";
import { PAGE_HTML, pageUri } from "./pages.ts";

const ABOUT: Record<WidgetName, { title: string; description: string }> = {
	"order-form": { title: "Order form", description: "A form for one new sales order, opened by open_order_form. The user fills it in, sees the total and saves it with create_order." },
	"orders-table": { title: "Orders table", description: "The orders that list_orders found, as a table: ten at a time, newest first, with buttons for the rest." },
	"sales-chart": { title: "Sales chart", description: "The totals that get_sales_summary found, as a chart by month, product or customer, with every number beside it." },
};

// Said out loud instead of left to each app's defaults, which differ.
const ui: McpUiResourceMeta = {
	// The page needs no other address, so the sandbox may block them all.
	csp: { connectDomains: [], resourceDomains: [] },
	// The app draws the box around the page, so it looks like that app's other boxes.
	prefersBorder: true,
};

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Serves the widget pages as MCP Apps resources. An app reads one when a tool
 * points to it (_meta.ui.resourceUri), and then hands it that tool's result.
 *
 * A page is the same for everyone and holds no company's data. That is why this
 * takes no tenant context, and why a shared cache may keep the page.
 */
export function registerWidgets(server: McpServer): void {
	for (const name of WIDGETS) {
		const page = (uri: URL) => ({
			contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: PAGE_HTML[name], _meta: { ui } }],
		});
		// The address changes whenever the page does, so what is behind it never changes.
		registerAppResource(server, name, pageUri(name), { ...ABOUT[name], _meta: { ui } }, (uri) => ({
			...page(uri),
			ttlMs: ONE_DAY_MS,
			cacheScope: "public" as const,
		}));

		// An older chat still asks for the page as it was before a deploy. That page is gone,
		// so it gets today's, which shows a plain message if the old result no longer fits.
		// Not cached, because what these addresses return does change.
		server.registerResource(
			`${name}-older-versions`,
			new ResourceTemplate(pageUri(name, "{version}"), { list: undefined }),
			{ ...ABOUT[name], mimeType: RESOURCE_MIME_TYPE },
			(uri, { version }) => {
				if (typeof version !== "string" || !/^[0-9a-f]{12}$/.test(version)) throw new ResourceNotFoundError(uri.href);
				return page(uri);
			},
		);
	}
}

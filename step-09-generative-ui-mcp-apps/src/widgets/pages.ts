import orderForm from "../../dist/widgets/order-form.html?raw";
import ordersTable from "../../dist/widgets/orders-table.html?raw";
import salesChart from "../../dist/widgets/sales-chart.html?raw";
import versions from "../../dist/widgets/versions.json";
import type { WidgetName } from "./names.ts";

/**
 * The built widget pages, as text inside the Worker. `npm run build:widgets`
 * makes them, and `npm run dev`, `test`, `typecheck` and `deploy` run it first.
 * If an import above can't be found, run it once.
 *
 * A page is the same for every company: the data comes later, in a tool's result.
 */
export const PAGE_HTML: Record<WidgetName, string> = {
	"order-form": orderForm,
	"orders-table": ordersTable,
	"sales-chart": salesChart,
};

/**
 * A page's ui:// address. It holds a hash of the page, because apps may keep a
 * page for as long as its address stays the same: a changed page gets a new one.
 */
export const pageUri = (name: WidgetName, version: string = versions[name]): string => `ui://stockroom/${name}.${version}.html`;

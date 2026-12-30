import type { App } from "@modelcontextprotocol/ext-apps";
import { useState } from "react";
import { type OrderList, orderListSchema } from "../../src/tools/results.ts";
import { asTable } from "../../src/tools/shared.ts";
import { formats } from "../shared/format.ts";
import { Frame, Notice } from "../shared/frame.tsx";
import { mount } from "../shared/mount.tsx";
import { readResult } from "../shared/read-result.ts";
import { useToolView } from "../shared/use-tool-view.ts";
import { endOf, FETCH, position, ROWS } from "./paging.ts";

/** Asks the server for the orders after these, through the app. Undefined when that didn't work. */
async function loadMore(app: App, cursor: string): Promise<OrderList | undefined> {
	try {
		// The app sends it with the user's own sign-in. The cursor carries the filters.
		const view = readResult(orderListSchema, await app.callServerTool({ name: "list_orders", arguments: { cursor, limit: FETCH } }));
		return view.state === "ready" ? view.data : undefined;
	} catch {
		// The app doesn't let a page call tools, the user said no, or no answer came.
		return undefined;
	}
}

/** Tells the model what is on screen, so that "what about the third one?" works. Not every app offers this. */
function tellModel(app: App, orders: OrderList["orders"]): void {
	if (!app.getHostCapabilities()?.updateModelContext) return;
	const text = `The orders table now shows these orders:\n${asTable(orders)}`;
	// The table works without it, so a failure needs no message.
	app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
}

function Orders({ app, first, fromCursor, locale }: { app: App; first: OrderList; fromCursor: boolean; locale?: string }) {
	const [list, setList] = useState(first);
	const [start, setStart] = useState(0);
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState(false);

	const { orders, nextCursor, matchingOrders, matchingTotal } = list;
	const end = endOf(start, orders.length);
	const hasNext = end < orders.length || nextCursor !== null;
	const { amount, day } = formats(locale);

	const show = (from: number, rows: OrderList["orders"]) => {
		setStart(from);
		tellModel(app, rows.slice(from, endOf(from, rows.length)));
	};
	const next = async () => {
		if (loading || !hasNext) return;
		setFailed(false);
		if (end < orders.length || nextCursor === null) return show(end, orders);
		setLoading(true);
		const more = await loadMore(app, nextCursor);
		setLoading(false);
		if (!more) return setFailed(true);
		const all = [...orders, ...more.orders];
		setList({ ...more, orders: all });
		if (all.length > end) show(end, all);
	};
	const previous = () => {
		if (loading || start === 0) return;
		setFailed(false);
		show(Math.max(0, start - ROWS), orders);
	};

	return (
		<>
			<table>
				<caption>
					{matchingOrders} {matchingOrders === 1 ? "order" : "orders"}, {amount(matchingTotal)} in all, newest first
				</caption>
				<thead>
					<tr>
						<th scope="col">Order</th>
						<th scope="col" className="wide">Date</th>
						<th scope="col">Customer</th>
						<th scope="col" className="wide">City</th>
						<th scope="col" className="wide number">Products</th>
						<th scope="col" className="number">Total</th>
					</tr>
				</thead>
				<tbody>
					{/* On a phone the "wide" columns go, and the "narrow" lines show the same values instead. */}
					{orders.slice(start, end).map((order) => (
						<tr key={order.orderNo}>
							<th scope="row" className="whole">
								{order.orderNo}
								<span className="narrow">{day(order.orderDate)}</span>
							</th>
							<td className="wide whole">{day(order.orderDate)}</td>
							<td className="name">
								{/* bdi: an Arabic or Hebrew name doesn't turn the text around it. */}
								<bdi>{order.customer}</bdi>
								<span className="narrow"><bdi>{order.city}</bdi></span>
							</td>
							<td className="wide"><bdi>{order.city}</bdi></td>
							<td className="wide number">{order.lines}</td>
							<td className="number">
								{amount(order.total)}
								<span className="narrow">{order.lines} {order.lines === 1 ? "product" : "products"}</span>
							</td>
						</tr>
					))}
				</tbody>
			</table>
			{failed && <p role="alert">The next orders didn't load. Try again, or ask for them in the chat.</p>}
			{(start > 0 || hasNext) && (
				<div className="pager">
					<p className="quiet" aria-live="polite">{loading ? "Loading…" : position(start, end, matchingOrders, fromCursor)}</p>
					{/* aria-disabled, not disabled: a disabled button drops the keyboard's place. */}
					<button type="button" aria-disabled={loading || start === 0} onClick={previous}>Previous</button>
					<button type="button" aria-disabled={loading || !hasNext} onClick={() => void next()}>Next</button>
				</div>
			)}
		</>
	);
}

function OrdersTable() {
	const { app, view, context, input } = useToolView("orders-table", orderListSchema);
	return (
		<Frame view={view} context={context} label="orders">
			{(list) => {
				if (list.matchingOrders === 0) return <Notice title="No orders match.">Try a wider period, or part of the name.</Notice>;
				if (list.orders.length === 0) return <Notice title="No more orders.">That was the last of {list.matchingOrders}.</Notice>;
				return app && <Orders app={app} first={list} fromCursor={typeof input.cursor === "string"} locale={context.locale} />;
			}}
		</Frame>
	);
}

mount(<OrdersTable />);

import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { type SalesSummary, salesSummarySchema } from "../../src/tools/results.ts";
import { formats } from "../shared/format.ts";
import { Frame, Notice } from "../shared/frame.tsx";
import { mount } from "../shared/mount.tsx";
import { useToolView } from "../shared/use-tool-view.ts";
import { everyMonth, type Month, namedEvery, scale, thickness } from "./months.ts";
import "./chart.css";

type Formats = ReturnType<typeof formats>;

const ordersIn = (count: number, { count: write }: Formats) => `${write(count)} ${count === 1 ? "order" : "orders"}`;

/** The width there is to draw in, now and after every change. 0 until it is known. */
function useWidth() {
	const box = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		if (!box.current) return;
		const watch = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
		watch.observe(box.current);
		return () => watch.disconnect();
	}, []);
	return { box, width };
}

// In pixels: the space above the plot, the plot, and the two lines of names below it.
const TOP = 8;
const PLOT = 160;
const NAMES = 40;
const BASE = TOP + PLOT;

/** A column that stands on the base line, with its two upper corners round. */
function columnPath(x: number, wide: number, high: number): string {
	const r = Math.min(4, wide / 2, high);
	return `M${x},${BASE}v${r - high}q0,${-r} ${r},${-r}h${wide - 2 * r}q${r},0 ${r},${r}v${high - r}z`;
}

/** One column per month. Point at one, tap it or use the arrow keys to read its numbers. */
function Columns({ months, write }: { months: Month[]; write: Formats }) {
	const { box, width } = useWidth();
	const [picked, setPicked] = useState<number>();

	const highest = Math.max(...months.map((one) => one.revenue));
	const ticks = scale(highest);
	const height = (value: number) => (value / (ticks.at(-1) || 1)) * PLOT;
	// The amounts beside the scale are about seven pixels a digit.
	const left = Math.max(...ticks.map((tick) => write.short(tick).length)) * 7 + 10;
	const space = Math.max(1, (width - left) / months.length);
	const wide = thickness(space);
	const every = namedEvery(space);

	const best = months.findIndex((one) => one.revenue === highest);
	const shown = months[picked ?? best];
	if (!shown) return null;

	const pickByKey = (event: KeyboardEvent) => {
		const at = picked ?? best;
		const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: months.length - 1 }[event.key];
		if (to === undefined) return;
		event.preventDefault();
		setPicked(Math.min(Math.max(to, 0), months.length - 1));
	};
	const pickByPointer = (event: PointerEvent<SVGSVGElement>) => {
		const at = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - left) / space);
		if (at >= 0 && at < months.length) setPicked(at);
	};

	return (
		<>
			<p className="readout">
				<strong>{write.amount(shown.revenue)}</strong>{" "}
				<span className="quiet">
					{write.month(shown.month)}, {ordersIn(shown.orders, write)}
					{months.length > 1 && highest > 0 && shown.revenue === highest && ", the highest"}
				</span>
			</p>
			<div ref={box} style={{ minHeight: BASE + NAMES }}>
				{width > 0 && (
					// A slider, because that is how it works with the keyboard and a screen reader: one stop, and the arrows move along.
					<svg
						width={width}
						height={BASE + NAMES}
						role="slider"
						tabIndex={0}
						aria-label="Revenue by month"
						aria-valuemin={1}
						aria-valuemax={months.length}
						aria-valuenow={(picked ?? best) + 1}
						aria-valuetext={`${write.month(shown.month)}: ${write.amount(shown.revenue)}, ${ordersIn(shown.orders, write)}`}
						onKeyDown={pickByKey}
						onPointerMove={pickByPointer}
						onPointerDown={pickByPointer}
						// After a tap the finger is gone, but the numbers should stay.
						onPointerLeave={(event) => event.pointerType === "mouse" && setPicked(undefined)}
					>
						{picked !== undefined && <rect className="picked" x={left + picked * space} y={TOP} width={space} height={PLOT} />}
						{ticks.map((tick) => (
							<g key={tick}>
								<line className="grid" x1={left} x2={width} y1={BASE - height(tick)} y2={BASE - height(tick)} />
								<text x={left - 8} y={BASE - height(tick)} dy="0.35em" textAnchor="end">{write.short(tick)}</text>
							</g>
						))}
						{months.map(({ month, revenue }, i) => {
							const middle = left + (i + 0.5) * space;
							const named = i % every === 0 && middle + 14 <= width;
							// The year once, and again where it changes.
							const newYear = i === 0 || months[i - every]?.month.slice(0, 4) !== month.slice(0, 4);
							return (
								<g key={month}>
									{revenue > 0 && <path className="column" d={columnPath(middle - wide / 2, wide, height(revenue))} />}
									{named && <text x={middle} y={BASE + 16} textAnchor="middle">{write.monthOnly(month)}</text>}
									{named && newYear && <text x={middle} y={BASE + 32} textAnchor="middle">{month.slice(0, 4)}</text>}
								</g>
							);
						})}
					</svg>
				)}
			</div>
		</>
	);
}

function MonthNumbers({ months, write }: { months: Month[]; write: Formats }) {
	return (
		<table aria-label="Revenue by month">
			<thead>
				<tr>
					<th scope="col">Month</th>
					<th scope="col" className="number">Orders</th>
					<th scope="col" className="number">Revenue</th>
				</tr>
			</thead>
			<tbody>
				{months.map(({ month, orders, revenue }) => (
					<tr key={month}>
						<th scope="row" className="whole">{write.month(month)}</th>
						<td className="number">{write.count(orders)}</td>
						<td className="number">{write.amount(revenue)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** So many months fit on a phone. More come only from a stray date, such as one order in 2000. */
const MOST_COLUMNS = 60;

function ByMonth({ found, write }: { found: Month[]; write: Formats }) {
	const months = everyMonth(found);
	if (months.length > MOST_COLUMNS) return <MonthNumbers months={found} write={write} />;
	return (
		<>
			<Columns months={months} write={write} />
			<details>
				<summary>All the numbers</summary>
				<MonthNumbers months={months} write={write} />
			</details>
		</>
	);
}

interface Group {
	name: string;
	about: string;
	count: number;
	revenue: number;
}

/** Products or customers, the most revenue first. The bars and the numbers are one table, so there is nothing to look up. */
function Ranked({ groups, what, counted, write }: { groups: Group[]; what: string; counted: string; write: Formats }) {
	const highest = Math.max(...groups.map((group) => group.revenue)) || 1;
	return (
		<table aria-label={`Revenue by ${what.toLowerCase()}`}>
			<thead>
				<tr>
					{/* All the width the numbers leave, for the bars. */}
					<th scope="col" style={{ width: "100%" }}>{what}</th>
					<th scope="col" className="number">{counted}</th>
					<th scope="col" className="number">Revenue</th>
				</tr>
			</thead>
			<tbody>
				{groups.map(({ name, about, count, revenue }, i) => (
					// Two customers may share a name and a city, so the place is part of the key.
					<tr key={`${i} ${name}`}>
						<th scope="row" className="name">
							<bdi>{name}</bdi> <span className="quiet"><bdi>{about}</bdi></span>
							<div className="bar" style={{ width: `${(revenue / highest) * 100}%` }} />
						</th>
						<td className="number">{write.count(count)}</td>
						<td className="number">{write.amount(revenue)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** The period the tool was asked for. An app may not say, and then neither does this. */
function period({ from, to }: Record<string, unknown>, { day }: Formats): string {
	const [first, last] = [from, to].map((date) => (typeof date === "string" ? day(date) : undefined));
	if (first && last) return `, ${first} to ${last}`;
	if (first) return `, from ${first}`;
	return last ? `, up to ${last}` : "";
}

function Sales({ summary, input, locale }: { summary: SalesSummary; input: Record<string, unknown>; locale?: string }) {
	const write = formats(locale);
	const { groupBy, rows, totalOrders, totalRevenue, firstOrderDate, lastOrderDate, truncated, revenueNotShown } = summary;
	if (firstOrderDate === null || lastOrderDate === null) return <Notice title="No orders yet.">There is nothing to add up.</Notice>;
	if (rows.length === 0) {
		return <Notice title="No sales in this period.">The orders run from {write.day(firstOrderDate)} to {write.day(lastOrderDate)}.</Notice>;
	}
	const products = rows.flatMap((row) => ("product" in row ? [{ name: row.product, about: row.category, count: row.units_sold, revenue: row.revenue }] : []));
	const customers = rows.flatMap((row) => ("customer" in row ? [{ name: row.customer, about: row.city, count: row.orders, revenue: row.revenue }] : []));
	const months = rows.flatMap((row) => ("month" in row ? [row] : []));
	return (
		<>
			<header className="heading">
				<h1>Revenue by {groupBy}</h1>
				<p className="quiet">{ordersIn(totalOrders, write)}, {write.amount(totalRevenue)} in all{period(input, write)}</p>
			</header>
			{groupBy === "month" && <ByMonth found={months} write={write} />}
			{groupBy === "product" && <Ranked groups={products} what="Product" counted="Units" write={write} />}
			{groupBy === "customer" && <Ranked groups={customers} what="Customer" counted="Orders" write={write} />}
			{truncated && (
				<p className="note quiet">
					{groupBy === "month" ? "Later months" : `Other ${groupBy}s`} bring in {write.amount(revenueNotShown)} more. Ask for them in the chat.
				</p>
			)}
		</>
	);
}

function SalesChart() {
	const { view, context, input } = useToolView("sales-chart", salesSummarySchema);
	return (
		<Frame view={view} context={context} label="sales">
			{(summary) => <Sales summary={summary} input={input} locale={context.locale} />}
		</Frame>
	);
}

mount(<SalesChart />);

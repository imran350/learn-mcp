import type { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";
import { type CreatedOrder, type OrderForm, orderFormSchema } from "../../src/tools/results.ts";
import { asTable, orderDays } from "../../src/tools/shared.ts";
import { formats } from "../shared/format.ts";
import { Frame, Notice } from "../shared/frame.tsx";
import { mount } from "../shared/mount.tsx";
import { tellModel } from "../shared/tell-model.ts";
import { useToolView } from "../shared/use-tool-view.ts";
import { type Draft, type Line, lineTotal, mayAddLine, problemWith, startDraft, toNewForm, toOrder } from "./draft.ts";
import { newForm, saveOrder } from "./save.ts";
import "./form.css";

const NO_NEW_FORM = "A new form didn't open. Ask for one in the chat.";

interface FormProps {
	app: App;
	form: OrderForm;
	locale?: string;
	onSaved: (saved: CreatedOrder) => void;
	onNewForm: (form: OrderForm) => void;
}

function Fields({ app, form, locale, onSaved, onNewForm }: FormProps) {
	const [draft, setDraft] = useState<Draft>(() => startDraft(form));
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string>();
	/** After a refusal this form may be used up, so a new one is offered. */
	const [refused, setRefused] = useState(false);
	const nextId = useRef(draft.lines.length);
	const addButton = useRef<HTMLButtonElement>(null);
	const { amount } = formats(locale);
	const { earliest, latest } = orderDays();

	const change = (part: Partial<Draft>) => {
		setDraft((before) => ({ ...before, ...part }));
		// It was about the form as it was. A wrong field gets a new message when the order is sent.
		setProblem(undefined);
	};
	const changeLine = (id: number, part: Partial<Line>) => change({ lines: draft.lines.map((line) => (line.id === id ? { ...line, ...part } : line)) });
	const removeLine = (id: number) => {
		change({ lines: draft.lines.filter((line) => line.id !== id) });
		// The button that had the focus is gone, and the keyboard's place with it.
		addButton.current?.focus();
	};

	const save = async () => {
		if (busy) return;
		const wrong = problemWith(draft);
		setProblem(wrong);
		setRefused(false);
		if (wrong) return;
		setBusy(true);
		// The same requestId every time, so pressing again can't make a second order.
		const outcome = await saveOrder(app, toOrder(draft, form.requestId));
		setBusy(false);
		if (outcome.state === "saved") {
			const { order } = outcome.saved;
			tellModel(app, `The user saved order ${order.orderNo} with the order form: ${order.customer}, ${order.orderDate}, total ${order.total}. It is done, so don't create it again.\n${asTable(order.items)}`);
			return onSaved(outcome.saved);
		}
		if (outcome.state === "refused") {
			setRefused(true);
			return setProblem(`The order wasn't saved. ${outcome.reason}`);
		}
		setProblem("No clear answer came back, so the order may or may not be saved. Press Create order again: this form can't make it twice. If that doesn't help, ask in the chat.");
	};
	const startAgain = async () => {
		if (busy) return;
		setBusy(true);
		const next = await newForm(app, toNewForm(draft));
		setBusy(false);
		if (next) onNewForm(next);
		else setProblem(NO_NEW_FORM);
	};

	const totals = draft.lines.map((line) => lineTotal(line, form));
	return (
		// The buttons below are plain ones. An app may block a form's own submit in
		// its sandbox, and then nothing at all would happen.
		<form onSubmit={(event) => event.preventDefault()}>
			<h1>New order</h1>
			{form.notFound.length > 0 && (
				<p className="quiet">
					Please choose these yourself, because they fit no name here, or more than one: <bdi>{form.notFound.join("; ")}</bdi>
				</p>
			)}
			<div className="two">
				<label>
					Customer
					<select value={draft.customer} onChange={(event) => change({ customer: event.target.value })}>
						<option value="">Choose a customer</option>
						{form.customers.map(({ name, city, email }) => (
							<option key={email ?? name} value={email ?? name}>
								{name}, {city}{email && `, ${email}`}
							</option>
						))}
					</select>
				</label>
				<label>
					Order date
					<input type="date" value={draft.date} min={earliest} max={latest} onChange={(event) => change({ date: event.target.value })} />
				</label>
			</div>
			<ol className="lines">
				{draft.lines.map((line, i) => (
					<li key={line.id}>
						<label>
							Product
							<select value={line.product} onChange={(event) => changeLine(line.id, { product: event.target.value })}>
								<option value="">Choose a product</option>
								{form.products.map(({ name, price }) => (
									// Once per order, so one that is on another line can't be chosen again.
									<option key={name} value={name} disabled={draft.lines.some((other) => other !== line && other.product === name)}>
										{name}, {amount(price)}
									</option>
								))}
							</select>
						</label>
						<label>
							Quantity
							<input type="number" inputMode="numeric" min={1} step={1} value={line.quantity} onChange={(event) => changeLine(line.id, { quantity: event.target.value })} />
						</label>
						<span className="amount">{totals[i] === undefined ? "" : amount(totals[i])}</span>
						{draft.lines.length > 1 && (
							<button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => removeLine(line.id)}>Remove</button>
						)}
					</li>
				))}
			</ol>
			{(form.customersNotListed > 0 || form.productsNotListed > 0) && (
				<p className="quiet">These lists are not complete. Name another customer or product in the chat to get a form with it.</p>
			)}
			<div className="buttons">
				<button
					type="button"
					ref={addButton}
					aria-disabled={!mayAddLine(draft, form)}
					onClick={() => mayAddLine(draft, form) && change({ lines: [...draft.lines, { id: nextId.current++, product: "", quantity: "1" }] })}
				>
					Add a product
				</button>
			</div>
			<div>
				<p className="total">
					<span>Total</span>
					<span>{amount(totals.reduce<number>((sum, one) => sum + (one ?? 0), 0))}</span>
				</p>
				<p className="quiet">The order gets the catalog's prices at the moment you save it.</p>
			</div>
			{problem && <p role="alert">{problem}</p>}
			<div className="buttons">
				<button type="button" className="main" aria-disabled={busy} onClick={() => void save()}>{busy ? "One moment…" : "Create order"}</button>
				{refused && <button type="button" aria-disabled={busy} onClick={() => void startAgain()}>Open a new form</button>}
			</div>
		</form>
	);
}

/** What the server saved, in its own numbers. */
function Saved({ app, saved: { created, order }, locale, onNewForm }: Pick<FormProps, "app" | "locale" | "onNewForm"> & { saved: CreatedOrder }) {
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const title = useRef<HTMLHeadingElement>(null);
	useEffect(() => title.current?.focus(), []);
	const { amount, count, day } = formats(locale);

	const another = async () => {
		if (busy) return;
		setBusy(true);
		setFailed(false);
		const next = await newForm(app, { items: [] });
		setBusy(false);
		if (next) onNewForm(next);
		else setFailed(true);
	};
	return (
		<div className="saved">
			<div>
				<h1 ref={title} tabIndex={-1}>{created ? `Order ${order.orderNo} is saved.` : `Order ${order.orderNo} was saved before. No second one was made.`}</h1>
				<p className="quiet"><bdi>{order.customer}</bdi>, <bdi>{order.city}</bdi>, {day(order.orderDate)}</p>
			</div>
			<table aria-label={`Order ${order.orderNo}`}>
				<thead>
					<tr>
						<th scope="col">Product</th>
						<th scope="col" className="number">Quantity</th>
						<th scope="col" className="wide number">Price</th>
						<th scope="col" className="number">Total</th>
					</tr>
				</thead>
				<tbody>
					{order.items.map((item) => (
						<tr key={item.product}>
							<th scope="row" className="name">
								<bdi>{item.product}</bdi>
								<span className="narrow">{amount(item.unitPrice)} each</span>
							</th>
							<td className="number">{count(item.quantity)}</td>
							<td className="wide number">{amount(item.unitPrice)}</td>
							<td className="number">{amount(item.lineTotal)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="total">
				<span>Total</span>
				<span>{amount(order.total)}</span>
			</p>
			{failed && <p role="alert">{NO_NEW_FORM}</p>}
			<div className="buttons">
				<button type="button" aria-disabled={busy} onClick={() => void another()}>{busy ? "One moment…" : "Another order"}</button>
			</div>
		</div>
	);
}

/** One order after another. The app opens the first form, and this page asks for the next ones. */
function Orders({ app, first, locale }: { app: App; first: OrderForm; locale?: string }) {
	const [form, setForm] = useState(first);
	const [saved, setSaved] = useState<CreatedOrder>();
	const open = (next: OrderForm) => {
		setSaved(undefined);
		setForm(next);
	};
	if (saved) return <Saved app={app} saved={saved} locale={locale} onNewForm={open} />;
	// The key gives every form fresh fields.
	return <Fields key={form.requestId} app={app} form={form} locale={locale} onSaved={setSaved} onNewForm={open} />;
}

function OrderFormPage() {
	const { app, view, context } = useToolView("order-form", orderFormSchema);
	return (
		<Frame view={view} context={context} label="order form">
			{(form) => {
				if (form.customers.length === 0) return <Notice title="There are no customers yet.">An order needs one, and this form can't add any.</Notice>;
				if (form.products.length === 0) return <Notice title="There are no products yet.">An order needs one, and this form can't add any.</Notice>;
				return app && <Orders key={form.requestId} app={app} first={form} locale={context.locale} />;
			}}
		</Frame>
	);
}

mount(<OrderFormPage />);

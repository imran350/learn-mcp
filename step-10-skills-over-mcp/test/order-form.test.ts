import { beforeAll, describe, expect, it } from "vitest";
import { LISTED } from "../src/db/order-form.ts";
import { type OrderForm, orderFormSchema } from "../src/tools/results.ts";
import { asOwner, B, threeCompanies } from "./companies.ts";
import { callTool, type Connection, type ToolResult } from "./helpers.ts";

// open_order_form, called over MCP with real tokens, as the companies in
// companies.ts, and then create_order with what the form would send.

const SLOW = { timeout: 60_000 };

let a: Connection;
let b: Connection;
let c: Connection;

beforeAll(async () => {
	({ a, b, c } = await threeCompanies());
}, 90_000);

const textOf = (result: ToolResult) => result.content[0]?.text ?? "";
const open = (who: Connection, args: Record<string, unknown> = {}) => callTool(who.token, "open_order_form", args);
async function formFor(who: Connection, args: Record<string, unknown> = {}): Promise<OrderForm> {
	const result = await open(who, args);
	expect(result.isError, textOf(result)).toBeUndefined();
	// The same check as the page makes.
	return orderFormSchema.parse(result.structuredContent);
}

describe("open_order_form", () => {
	it("lists the company's own customers and products, and no email address", SLOW, async () => {
		const result = await open(b);
		const form = orderFormSchema.parse(result.structuredContent);
		expect(form).toMatchObject({
			customers: [
				{ name: `${B} Mart`, city: `${B} Sialkot`, email: null },
				{ name: `${B} Shop`, city: `${B} Quetta`, email: null },
			],
			products: [
				{ name: `${B} Drill`, price: 1000 },
				{ name: `${B} Saw`, price: 500 },
				{ name: `${B} Unsold`, price: 50 },
			],
			customersNotListed: 0,
			productsNotListed: 0,
			filledIn: { customer: null, items: [], orderDate: null },
			notFound: [],
		});
		// An app without screens has only the text, so everything needed for create_order is in it.
		for (const part of [form.requestId, `${B} Mart`, `${B} Unsold`, "create_order"]) expect(textOf(result)).toContain(part);
		expect(JSON.stringify(result)).not.toContain("@");
	});

	it("fills in what the user already said, also from a part of a name", SLOW, async () => {
		const items = [{ product: "drill", quantity: 3 }, { product: `${B} SAW` }];
		const result = await open(b, { customer: "SHOP@b.example", items, orderDate: "2026-12-01" });
		const form = orderFormSchema.parse(result.structuredContent);
		expect(form.filledIn).toEqual({
			customer: `${B} Shop`,
			items: [{ product: `${B} Drill`, quantity: 3 }, { product: `${B} Saw`, quantity: null }],
			orderDate: "2026-12-01",
		});
		expect(form.notFound).toEqual([]);
		// The model may repeat this to the user, so it has to be what the form shows.
		expect(textOf(result)).toContain(`Filled in: the customer ${B} Shop, ${B} Quetta; 3 of ${B} Drill; ${B} Saw; the date 2026-12-01.`);
	});

	it.each([`${B} Shop (${B} Quetta)`, `${B} Shop, ${B} Quetta`, `${B} Shop.`])("knows the customer as a model may write them: %s", SLOW, async (customer) => {
		const form = await formFor(b, { customer });
		expect(form.filledIn.customer).toBe(`${B} Shop`);
		expect(form.notFound).toEqual([]);
	});

	it("says that the customer is still empty, whether none was sent or none fits", SLOW, async () => {
		const [none, unknown] = [textOf(await open(b)), textOf(await open(b, { customer: "Nobody" }))];
		expect(none).toContain("Nothing is filled in yet. No customer was sent, so that field is empty");
		expect(unknown).toContain("The customer field is empty");
		expect(unknown).toContain("Not filled in, because these fit nothing or more than one name: Nobody.");
		for (const text of [none, unknown]) expect(text).toContain("Don't say that a customer is filled in.");
	});

	it("leaves a name open that fits nothing here, or more than one, also when another company has it", SLOW, async () => {
		const form = await formFor(b, { customer: "Al-Noor Traders", items: [{ product: "Steel Shelf Unit (5-tier)", quantity: 2 }, { product: B }] });
		expect(form.filledIn).toEqual({ customer: null, items: [{ product: null, quantity: 2 }, { product: null, quantity: null }], orderDate: null });
		expect(form.notFound).toEqual(["Al-Noor Traders", "Steel Shelf Unit (5-tier)", B]);
		expect((await formFor(a, { customer: "Al-Noor Traders" })).filledIn.customer).toBe("Al-Noor Traders");
	});

	it("says so when there is nothing to choose from", SLOW, async () => {
		const result = await open(c);
		expect(textOf(result)).toContain("no customers yet");
		expect(orderFormSchema.parse(result.structuredContent)).toMatchObject({ customers: [], products: [] });
	});

	it("stays small for a large catalog, and still has what the user named", SLOW, async () => {
		await asOwner(async (client) => {
			await client.query("INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Only One', 'one@c.example', 'Hub')", [c.orgId]);
			await client.query(
				`WITH category AS (INSERT INTO public.categories (org_id, name) VALUES ($1, 'All') RETURNING category_id)
				 INSERT INTO public.products (org_id, category_id, name, list_price)
				 SELECT $1, category_id, 'Thing ' || lpad(n::text, 3, '0'), n FROM category, generate_series(1, $2::int) AS n`,
				[c.orgId, LISTED + 20],
			);
		});
		const last = `Thing ${LISTED + 20}`;
		const form = await formFor(c, { items: [{ product: last }] });
		expect(form.products).toHaveLength(LISTED);
		expect(form.productsNotListed).toBe(20);
		expect(form.products).toContainEqual({ name: last, price: LISTED + 20 });
		expect(form.filledIn.items).toEqual([{ product: last, quantity: null }]);

		// Customers too, by name with the city behind it, when they would come after the limit.
		await asOwner((client) =>
			client.query("INSERT INTO public.customers (org_id, name, email, city) SELECT $1, 'Customer-' || lpad(n::text, 3, '0'), n || '@c.example', 'Hub' FROM generate_series(1, $2::int) AS n", [c.orgId, LISTED + 20]),
		);
		for (const customer of [`Customer-${LISTED + 20} (Hub)`, `${LISTED + 20}, Hub`]) {
			const { customers, filledIn } = await formFor(c, { customer });
			expect(customers).toHaveLength(LISTED);
			expect(filledIn.customer).toBe(`Customer-${LISTED + 20}`);
		}
	});

	it("refuses a company, a price, a bad date and too many products", SLOW, async () => {
		const item = { product: `${B} Drill`, quantity: 1 };
		for (const args of [
			{ orgId: a.orgId },
			{ requestId: "my-own-request" },
			{ items: [{ ...item, price: 1 }] },
			{ items: [{ ...item, quantity: 0 }] },
			{ items: Array.from({ length: 51 }, () => item) },
			{ orderDate: "2026-02-30" },
			{ orderDate: "2999-01-01" },
		]) {
			const result = await open(b, args);
			expect(result.isError, JSON.stringify(args)).toBe(true);
			expect(result.structuredContent).toBeUndefined();
		}
	});
});

describe("the form's order", () => {
	const orders = async () => (await asOwner(async (client) => (await client.query("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1", [b.orgId])).rows[0]?.n)) as number;
	const send = (form: OrderForm, more: Record<string, unknown> = {}) =>
		callTool(b.token, "create_order", { customer: form.filledIn.customer, items: form.filledIn.items, orderDate: "2026-12-01", requestId: form.requestId, ...more });
	const shop = { customer: "shop", items: [{ product: "drill", quantity: 2 }] };

	it("is saved once, however often the form is sent, and not again after a change", SLOW, async () => {
		const before = await orders();
		const form = await formFor(b, shop);
		expect(await orders()).toBe(before);

		const first = await send(form);
		expect(first.structuredContent).toMatchObject({ created: true, order: { customer: `${B} Shop`, total: 2000 } });
		expect((await send(form)).structuredContent).toMatchObject({ created: false });
		const changed = await send(form, { items: [{ product: `${B} Drill`, quantity: 5 }] });
		// These words are how the page knows that nothing was saved.
		expect(textOf(changed)).toMatch(/^No order was created\. This request already made order SO-/);
		expect(await orders()).toBe(before + 1);
	});

	it("is another one with another form", SLOW, async () => {
		const [one, two] = [await formFor(b, shop), await formFor(b, shop)];
		expect(one.requestId).not.toBe(two.requestId);
		const before = await orders();
		expect([(await send(one)).structuredContent?.created, (await send(two)).structuredContent?.created]).toEqual([true, true]);
		expect(await orders()).toBe(before + 2);
	});

	it("can go to one of two customers with the same name", SLOW, async () => {
		await asOwner((client) =>
			client.query("INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Twin Store', 'one@twin.example', 'Hub'), ($1, 'Twin Store', 'two@twin.example', 'Lasbela')", [b.orgId]),
		);
		expect((await formFor(b, { customer: "Twin Store" })).filledIn.customer).toBeNull();
		const form = await formFor(b, { ...shop, customer: "two@twin.example" });
		expect(form.customers.filter((one) => one.name === "Twin Store").map((one) => one.email)).toEqual(["one@twin.example", "two@twin.example"]);
		expect((await send(form)).structuredContent).toMatchObject({ created: true, order: { customer: "Twin Store", city: "Lasbela" } });
	});
});

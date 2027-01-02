import { type CompanyPlaybook, playbookSchema } from "../src/playbook.ts";
import type { SqlClient } from "./migrate.ts";

/**
 * Two sample playbooks, as different as two real companies' would be. They go
 * with the policies of the same name in policies/, and agree with them. The
 * sample sales are around 233,000 a month in late 2026: just short of one target
 * and above the other, so the same month reads differently in each company.
 */
export const SAMPLE_PLAYBOOKS = {
	"company-a": {
		monthlyTarget: 250_000,
		quarterlyTarget: 750_000,
		yearlyTarget: 3_000_000,
		productTerms: [
			"Steel Shelf Unit (5-tier): delivered flat-packed. We don't assemble it.",
			"Cardboard boxes and packing tape: sold in full cartons only.",
		],
		signOffSteps: [
			"A discount above 15%: the sales manager approves it in writing before the order is confirmed.",
			"An order worth more than PKR 100,000: the sales manager checks the customer's unpaid invoices first.",
		],
	},
	"company-b": {
		monthlyTarget: 200_000,
		quarterlyTarget: 600_000,
		yearlyTarget: 2_400_000,
		productTerms: [
			"Steel Shelf Unit (5-tier): we assemble it on delivery, at no charge.",
			"Floor Cleaner 5L: at least four bottles in an order.",
			"Plastic Storage Bin 40L: ask the warehouse about stock before you promise a date.",
		],
		signOffSteps: ["A discount above 10%: the owner approves it in writing before it is offered.", "An order worth more than PKR 50,000: the owner phones the customer to confirm it."],
	},
} satisfies Record<string, CompanyPlaybook>;
export type SamplePlaybook = keyof typeof SAMPLE_PLAYBOOKS;

/**
 * Gives a company a sample playbook if it has none. Call it in a transaction that
 * is set to this company (setCompany). Returns false, changing nothing, when there
 * is one: its admins may have written it.
 */
export async function addSamplePlaybook(client: SqlClient, orgId: string, name: SamplePlaybook): Promise<boolean> {
	const p = playbookSchema.parse(SAMPLE_PLAYBOOKS[name]);
	const { rows } = await client.query(
		`INSERT INTO public.company_playbook (org_id, monthly_target, quarterly_target, yearly_target, product_terms, sign_off_steps)
		 VALUES ($1, $2, $3, $4, $5::text[], $6::text[]) ON CONFLICT (org_id) DO NOTHING RETURNING org_id`,
		[orgId, p.monthlyTarget, p.quarterlyTarget, p.yearlyTarget, p.productTerms, p.signOffSteps],
	);
	return rows.length > 0;
}

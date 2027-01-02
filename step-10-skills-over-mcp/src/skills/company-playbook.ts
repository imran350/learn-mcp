import type { CompanyPlaybook } from "../playbook.ts";
import template from "./company-playbook/SKILL.template.md?raw";

/**
 * The SKILL.md of one company's playbook. Our own words come from the template,
 * the same for every company. The company's go into one place in it, as JSON, so
 * every text stays between its own quotation marks and can't pass for one of our
 * instructions.
 *
 * The same playbook always gives the same bytes, and another one gives others.
 * An app compares the digest of those bytes to see that a skill has changed, so
 * nothing here may depend on the time or on who is asking.
 */
export function companyPlaybookSkill(playbook: CompanyPlaybook): string {
	const data = JSON.stringify(playbook, null, 2)
		// As JSON writes them in code: a text can't look like the end of this block, or like a tag.
		.replaceAll("`", "\\u0060")
		.replaceAll("<", "\\u003c");
	// A function, because "$&" in a plain replacement text has a meaning, and a company may type it.
	return template.replace("{{PLAYBOOK}}", () => data);
}

/**
 * Splits a policy into passages: ONE PER NUMBERED RULE.
 *
 *     # Returns                                        line 1, the title
 *
 *     1. Unopened goods can come back for 30 days.     line 3, a passage
 *     2. Opened goods can come back for 7 days.        line 4, a passage,
 *        Cleaning products can't.                      with this line in it
 *
 * A rule is the smallest piece that still makes sense alone, so it is the right
 * size to find and to cite. An exception has to be inside its rule, as above:
 * as a rule of its own, a search could find one without the other.
 */

export interface PolicyRule {
	/** Where the rule starts in the document, counted from 1. This is what an answer cites. */
	line: number;
	content: string;
}

export interface PolicyText {
	/** From a first line like "# Returns", if there is one. */
	title: string | undefined;
	rules: PolicyRule[];
}

/** The document can't be split. The message says what to change. */
export class PolicyFormatError extends Error {
	override name = "PolicyFormatError";
}

// At the very start of the line, so an indented list inside a rule stays with it.
const RULE = /^\d{1,3}\.\s+\S/;

export function splitPolicy(text: string): PolicyText {
	let title: string | undefined;
	const rules: PolicyRule[] = [];
	for (const [i, raw] of text.split(/\r?\n/).entries()) {
		const line = raw.trimEnd();
		const current = rules.at(-1);
		if (line === "") continue;
		if (RULE.test(line)) rules.push({ line: i + 1, content: line });
		else if (title === undefined && !current && /^# \S/.test(line)) title = line.slice(2).trim();
		else if (current && !line.startsWith("#")) current.content += ` ${line.trim()}`;
		// Never skipped: text that isn't in a passage can't be found, and nobody would know.
		else throw new PolicyFormatError(`Line ${i + 1} isn't part of a numbered rule, so no search could find it. Put it in a rule that starts with a number, such as "3. ".`);
	}
	if (rules.length === 0) throw new PolicyFormatError('There are no numbered rules. Start each rule on its own line with a number, such as "1. ".');
	return { title, rules };
}

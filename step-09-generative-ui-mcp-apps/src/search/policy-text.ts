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
	/** From a first line like "# Returns". */
	title: string;
	rules: PolicyRule[];
}

/**
 * The largest document one call may save. The whole text goes through the chat,
 * and every rule through the embedding model. A rule also has a limit of its own:
 * a long one is usually several rules, with one blurred meaning that no question
 * is close to, and an answer can hold three of them.
 */
export const POLICY_LIMITS = { characters: 20_000, rules: 100, ruleCharacters: 1_000, titleCharacters: 100 };

/** The document can't be split, or is too large. The message says what to change. */
export class PolicyFormatError extends Error {
	override name = "PolicyFormatError";
}

const AS_SEVERAL = 'Save it as several documents, each with its own ID, such as "returns" and "delivery".';

// At the very start of the line, so an indented list inside a rule stays with it.
const RULE = /^\d{1,3}\.\s+\S/;

export function splitPolicy(text: string): PolicyText {
	const most = POLICY_LIMITS;
	if (text.length > most.characters) throw new PolicyFormatError(`This document is too large: it has ${text.length} characters, and the most is ${most.characters}. ${AS_SEVERAL}`);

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
	if (!title) throw new PolicyFormatError('There is no title. Start with one on a line of its own, such as "# Discounts".');

	if (title.length > most.titleCharacters) throw new PolicyFormatError(`The title is too long: it has ${title.length} characters, and the most is ${most.titleCharacters}.`);
	if (rules.length > most.rules) throw new PolicyFormatError(`This document is too large: it has ${rules.length} rules, and the most is ${most.rules}. ${AS_SEVERAL}`);
	const long = rules.find(({ content }) => content.length > most.ruleCharacters);
	if (long) {
		throw new PolicyFormatError(
			`The rule on line ${long.line} is too long: it has ${long.content.length} characters, and the most is ${most.ruleCharacters}. Make it several numbered rules, each with its own exceptions inside it.`,
		);
	}
	return { title, rules };
}

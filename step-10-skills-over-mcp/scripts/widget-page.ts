/**
 * What a built widget page must be, so that it works in any app's sandbox. Used
 * by the build, which stops on a problem, and by the unit tests.
 */

/** Far above a React page (about 450 KB), so passing it means something unexpected was bundled. */
export const MAX_PAGE_BYTES = 700_000;

/** What is wrong with a page. Empty when it is ready to serve. */
export function pageProblems(html: string): string[] {
	const problems: string[] = [];
	if (!/^\s*<!doctype html>/i.test(html)) problems.push("It doesn't start with <!doctype html>.");

	// The tags alone: the code inside a <script> may mention any address without loading it.
	const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1] ?? "").join("\n");
	const tags = html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?<\/\2>/gi, "$1");
	// The sandbox blocks every outside file, and then the page is a blank box.
	if (/<[a-z][^>]*\s(?:src|href)\s*=\s*["']?(?!data:)/i.test(tags)) problems.push("A tag loads another file. Everything must be inside the page.");
	if (/@import|url\(\s*["']?(?!data:|#)/i.test(styles)) problems.push("Its CSS loads another file. Everything must be inside the page.");
	// What the build turns light-dark() into for older browsers (see cssTarget in build-widgets.ts).
	if (styles.includes("--lightningcss-")) problems.push("Its colours follow the computer's theme. They must follow the app's.");

	const bytes = new TextEncoder().encode(html).length;
	if (bytes > MAX_PAGE_BYTES) problems.push(`It is ${bytes} bytes, and the most is ${MAX_PAGE_BYTES}.`);
	return problems;
}

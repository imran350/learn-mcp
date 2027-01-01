import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { WIDGETS, type WidgetName } from "../src/widgets/names.ts";
import { pageProblems } from "./widget-page.ts";

/**
 * npm run build:widgets
 *
 * Turns each folder in widgets/ into ONE HTML file with its code and styles
 * inside: dist/widgets/<name>.html. An app shows it in a sandbox that blocks
 * every other file, so nothing may be left outside it. It also writes
 * versions.json, a hash of each page, for the pages' addresses.
 *
 * src/widgets/pages.ts puts these files into the Worker, so they have to exist
 * before the Worker is built. That is why `npm run deploy` runs this first.
 */

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "dist", "widgets");

async function buildPage(name: WidgetName): Promise<string> {
	const result = await build({
		root: join(ROOT, "widgets", name),
		// Not the step's vite.config.ts: that one is for the Worker.
		configFile: false,
		logLevel: "warn",
		plugins: [viteSingleFile()],
		// Kept in memory, so a page with a problem never reaches dist/.
		build: {
			write: false,
			modulePreload: false,
			// The first browsers with light-dark(). For older ones, Vite rewrites it to follow the
			// computer's theme, and a light chat on a dark computer then gets white text on white.
			cssTarget: ["chrome123", "firefox120", "safari17.5"],
		},
	});
	if (!("output" in result)) throw new Error(`${name}: expected one build result.`);
	const files = [...result.output];
	const [page] = files;
	if (files.length !== 1 || page?.type !== "asset") {
		throw new Error(`${name}: expected one HTML file, but got ${files.map((file) => file.fileName).join(", ")}.`);
	}
	return typeof page.source === "string" ? page.source : new TextDecoder().decode(page.source);
}

const pages = await Promise.all(WIDGETS.map(async (name) => ({ name, html: await buildPage(name) })));

const problems = pages.flatMap(({ name, html }) => pageProblems(html).map((problem) => `${name}: ${problem}`));
if (problems.length > 0) throw new Error(`Nothing was written.\n${problems.join("\n")}`);

await mkdir(OUT, { recursive: true });
const versions: Record<string, string> = {};
for (const { name, html } of pages) {
	versions[name] = createHash("sha256").update(html).digest("hex").slice(0, 12);
	await writeFile(join(OUT, `${name}.html`), html);
	console.log(`Built ${name}: ${Math.round(Buffer.byteLength(html) / 1000)} KB, version ${versions[name]}`);
}
await writeFile(join(OUT, "versions.json"), `${JSON.stringify(versions, null, 2)}\n`);

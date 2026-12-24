import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * npm run deploy:secrets
 *
 * Run this yourself, in your own terminal, right before the FIRST deploy. It
 * writes the one secret the deployed Worker needs, a new random
 * BETTER_AUTH_SECRET, to step07-secrets.env in your temp folder ($env:TEMP),
 * outside the repo. The value is not printed, and .dev.vars is not touched.
 * Delete the file once the deploy has worked.
 *
 * The database password isn't here: Hyperdrive holds it, so the Worker has no
 * connection string to leak.
 *
 * Deploying a new BETTER_AUTH_SECRET signs everyone out.
 */

const FILE = join(tmpdir(), "step07-secrets.env");

// 32 random bytes: 43 characters.
const authSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
// JSON, whatever the file's name: `cf deploy --secrets-file` reads JSON exactly
// as written, but lets the terminal's variables override a .env file's values.
// "wx" refuses to overwrite; 0o600 is owner-only where the system supports it.
await writeFile(FILE, `${JSON.stringify({ BETTER_AUTH_SECRET: authSecret }, null, 2)}\n`, { flag: "wx", mode: 0o600 });

console.log(`Wrote BETTER_AUTH_SECRET to ${FILE}. The value is not shown.`);
console.log("Next: deploy with --secrets-file, then delete the file.");

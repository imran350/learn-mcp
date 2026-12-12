import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04, so
		// no nodejs_compat flag is needed.
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			// The notes live in Workers KV, readable from every copy of the Worker.
			// The learn-mcp-step-03-notes namespace
			// (`npx cf kv namespaces create --title learn-mcp-step-03-notes`), so
			// step 03 never touches step 02's notes. An ID isn't a secret. Local dev
			// and tests use a simulated namespace.
			NOTES: bindings.kv({ id: "2231f427e3c3445f832f4d6d7234346e" }),
		},
	},
});

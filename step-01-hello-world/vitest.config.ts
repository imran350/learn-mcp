import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs tests inside the Workers runtime, reading cloudflare.config.ts.
export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
});

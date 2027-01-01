import { describe, expect, it } from "vitest";
import {
	assertMigratableBranch,
	assertRoomForBranch,
	type Branch,
	isDeletableTestBranch,
	NeonApi,
	newTestBranchName,
	staleTestBranches,
} from "../scripts/neon.ts";

// The test setup deletes Neon branches, so this guard must never let it
// delete production or any step's own branch, and the db scripts must never
// change an earlier step's branch while it is being graded. These tests use a fake Neon API
// and never touch your real project.

const NOW = new Date("2026-12-22T12:00:00Z");
const HOURS_AGO = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function branch(name: string, extra: Partial<Branch> = {}): Branch {
	return { id: `br-${name}`, name, created_at: HOURS_AGO(5), ...extra };
}

const PROJECT = [
	branch("production", { default: true }),
	branch("step-05"),
	branch("step-05-dev"),
	branch("step-06"),
	branch("step-06-dev"),
	branch("step-07"),
	branch("step-07-dev"),
	branch("step-08"),
	branch("step-08-dev"),
	branch("step-09"),
	branch("step-09-dev"),
	branch("step-10"),
	branch("step-10-dev"),
	branch("test-run-20261222T060000Z-old123"),
	branch("test-run-20261222T115500Z-new456", { created_at: HOURS_AGO(0.1) }),
];

/** A fake Neon API that serves PROJECT and records every DELETE it receives. */
function fakeNeon(branches: Branch[] = PROJECT) {
	const deleted: string[] = [];
	const fetchFn: typeof fetch = async (input, init) => {
		const path = new URL(String(input)).pathname.replace(/^\/api\/v2\/projects\/proj-test/, "");
		if (path === "/branches") return Response.json({ branches });
		const found = branches.find((b) => path === `/branches/${b.id}`);
		if (!found) return new Response("not found", { status: 404 });
		if (init?.method === "DELETE") {
			deleted.push(found.name);
			return Response.json({ branch: found, operations: [] });
		}
		return Response.json({ branch: found });
	};
	return { api: new NeonApi("fake-key", "proj-test", fetchFn), deleted };
}

describe("the Neon branch delete guard", () => {
	it("accepts only names shaped like test-run-<UTC time>-<random>", () => {
		expect(isDeletableTestBranch(branch(newTestBranchName(NOW)))).toBe(true);
		for (const name of [
			"production",
			"step-05",
			"step-05-dev",
			"step-06",
			"step-06-dev",
			"step-07",
			"step-07-dev",
			"step-08",
			"step-08-dev",
			"step-09",
			"step-09-dev",
			"step-10",
			"step-10-dev",
			"main",
			"test-run-",
			"test-run-step-10",
			"test-run-20261222T060000Z",
			"test-run-20261222T060000Z-ABC123",
			"my-test-run-20261222T060000Z-abc123",
			"test-run-20261222T060000Z-abc123-extra",
		]) {
			expect(isDeletableTestBranch(branch(name)), name).toBe(false);
		}
	});

	it("refuses a default or protected branch even with a test-run name", () => {
		expect(isDeletableTestBranch(branch("test-run-20261222T060000Z-abc123", { default: true }))).toBe(false);
		expect(isDeletableTestBranch(branch("test-run-20261222T060000Z-abc123", { protected: true }))).toBe(false);
	});

	it("never sends a DELETE for production or any step's branch", async () => {
		const { api, deleted } = fakeNeon();
		for (const name of ["production", "step-05", "step-05-dev", "step-06", "step-06-dev", "step-07", "step-07-dev", "step-08", "step-08-dev", "step-09", "step-09-dev", "step-10", "step-10-dev"]) {
			await expect(api.deleteTestBranch(`br-${name}`)).rejects.toThrow(/Refusing to delete/);
		}
		expect(deleted).toEqual([]);
	});

	it("re-reads the branch before deleting, so a stale ID can't hit a renamed branch", async () => {
		// The ID once belonged to a test branch, but Neon now says it's step-10.
		const { api, deleted } = fakeNeon([{ id: "br-was-a-test", name: "step-10", created_at: HOURS_AGO(5) }]);
		await expect(api.deleteTestBranch("br-was-a-test")).rejects.toThrow(/Refusing to delete Neon branch "step-10"/);
		expect(deleted).toEqual([]);
	});

	it("deletes a test-run branch", async () => {
		const { api, deleted } = fakeNeon();
		await api.deleteTestBranch("br-test-run-20261222T060000Z-old123");
		expect(deleted).toEqual(["test-run-20261222T060000Z-old123"]);
	});

	it("cleans up only stale test-run branches, never a run still in progress", () => {
		expect(staleTestBranches(PROJECT, NOW).map((b) => b.name)).toEqual(["test-run-20261222T060000Z-old123"]);
	});

	it("stops with a clear message at the free plan's 10 branches", () => {
		const ten = Array.from({ length: 10 }, (_, i) => branch(`b${i}`));
		expect(() => assertRoomForBranch(ten)).toThrow(/already has 10 branches/);
		expect(() => assertRoomForBranch(ten.slice(1))).not.toThrow();
	});

	it("never migrates production or the default branch", () => {
		expect(() => assertMigratableBranch(branch("production"))).toThrow(/Refusing to migrate/);
		expect(() => assertMigratableBranch(branch("anything", { default: true }))).toThrow(/Refusing to migrate/);
		expect(() => assertMigratableBranch(branch("step-10"))).not.toThrow();
		expect(() => assertMigratableBranch(branch("step-10-dev"))).not.toThrow();
	});

	it("asks Neon for the direct host, and refuses the pooler's", async () => {
		const asked: URL[] = [];
		const api = (host: string) =>
			new NeonApi("fake-key", "proj-test", async (input) => {
				const url = new URL(String(input));
				if (url.pathname.endsWith("/databases")) return Response.json({ databases: [{ name: "neondb", owner_name: "neondb_owner" }] });
				asked.push(url);
				return Response.json({ uri: `postgresql://neondb_owner:fake@${host}/neondb?sslmode=require` });
			});
		const direct = new URL(await api("ep-a-1.region.aws.neon.tech").ownerConnectionString("br-1"));
		expect(direct.hostname).toBe("ep-a-1.region.aws.neon.tech");
		expect(direct.searchParams.get("sslmode")).toBe("verify-full");
		expect(asked[0]?.searchParams.get("pooled")).toBe("false");
		await expect(api("ep-a-1-pooler.region.aws.neon.tech").ownerConnectionString("br-1")).rejects.toThrow(/needs the direct one/);
	});

	it("never changes an earlier step's branch, which is still being graded", () => {
		for (const name of ["step-05", "step-05-dev", "step-06", "step-06-dev", "step-07", "step-07-dev", "step-08", "step-08-dev", "step-09", "step-09-dev"]) {
			expect(() => assertMigratableBranch(branch(name)), name).toThrow(/belongs to an earlier step/);
		}
	});
});

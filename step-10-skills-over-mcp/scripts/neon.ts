/**
 * A small client for the parts of the Neon API this step needs: list, create
 * and delete branches, and get a branch's connection string. It uses only
 * fetch, so the test setup (Node), the db scripts (Node) and the guard tests
 * (Workers runtime) all share this one file.
 *
 * THE DELETE GUARD. The only way this file deletes a branch is
 * deleteTestBranch(), and it refuses any branch that isn't clearly a branch a
 * test run made: the name must look exactly like test-run-<UTC time>-<random>,
 * it must not be one of the protected names, and Neon must not mark it as the
 * default or a protected branch. It re-reads the branch from Neon right before
 * deleting, so a stale list can't point it at the wrong branch. There is no
 * other delete call in this step. test/neon-guard.test.ts checks all of this.
 *
 * API reference: https://api-docs.neon.tech/reference/getting-started-with-neon-api
 */

const API = "https://console.neon.tech/api/v2";

/**
 * Earlier steps' branches, in the same Neon project and still being graded.
 * No script in this step may migrate, seed or change a password on them.
 */
export const EARLIER_STEP_BRANCH_NAMES: readonly string[] = ["step-05", "step-05-dev", "step-06", "step-06-dev", "step-07", "step-07-dev", "step-08", "step-08-dev", "step-09", "step-09-dev"];

/** Branches no script may ever delete, whatever else is true. */
export const PROTECTED_BRANCH_NAMES: readonly string[] = ["production", ...EARLIER_STEP_BRANCH_NAMES, "step-10", "step-10-dev"];

/** The database Neon makes in every new project. */
export const MAIN_DATABASE = "neondb";

/** The empty branch every test branch is made from. Never migrated. */
export const TEST_PARENT_BRANCH = "production";

export const TEST_BRANCH_PREFIX = "test-run-";

/** test-run-20261222T061500Z-ab12cd: the prefix, a UTC time, six random characters. */
const TEST_BRANCH_NAME = /^test-run-\d{8}T\d{6}Z-[a-z0-9]{6}$/;

/** Neon's free plan allows 10 branches per project. */
export const BRANCH_LIMIT = 10;

/** A test branch expires on its own after this long, and is "stale" after it. */
export const TEST_BRANCH_LIFETIME_MS = 2 * 60 * 60 * 1000;

export interface Branch {
	id: string;
	name: string;
	default?: boolean;
	protected?: boolean;
	created_at: string;
}

interface Operation {
	id: string;
	status: string;
}

/** A name for a new test branch, from the current time and a random suffix. */
export function newTestBranchName(now: Date): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
	const random = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
	return `${TEST_BRANCH_PREFIX}${stamp}-${random}`;
}

/** True only for a branch a test run made and nothing else. */
export function isDeletableTestBranch(branch: Branch): boolean {
	return (
		TEST_BRANCH_NAME.test(branch.name) &&
		!PROTECTED_BRANCH_NAMES.includes(branch.name) &&
		branch.default !== true &&
		branch.protected !== true
	);
}

/** Throws unless isDeletableTestBranch() is true. Called right before every delete. */
export function assertDeletableTestBranch(branch: Branch): void {
	if (!isDeletableTestBranch(branch)) {
		throw new Error(
			`Refusing to delete Neon branch "${branch.name}" (${branch.id}): only branches named ${TEST_BRANCH_PREFIX}<time>-<random> that are not default or protected may be deleted.`,
		);
	}
}

/** Test branches older than the lifetime: left behind by a run that crashed. */
export function staleTestBranches(branches: Branch[], now: Date): Branch[] {
	return branches.filter(
		(b) => isDeletableTestBranch(b) && now.getTime() - new Date(b.created_at).getTime() > TEST_BRANCH_LIFETIME_MS,
	);
}

/** Throws a clear error if one more branch would pass the plan's limit. */
export function assertRoomForBranch(branches: Branch[]): void {
	if (branches.length >= BRANCH_LIMIT) {
		throw new Error(
			`Your Neon project already has ${branches.length} branches (the free plan allows ${BRANCH_LIMIT}), so the test run can't make its own. ` +
				`Delete a branch you no longer need in the Neon console. Branches now: ${branches.map((b) => b.name).join(", ")}.`,
		);
	}
}

/** Throws unless a script may change this branch: never production, the default or an earlier step's. */
export function assertMigratableBranch(branch: Branch): void {
	if (branch.name === TEST_PARENT_BRANCH || branch.default === true) {
		throw new Error(`Refusing to migrate Neon branch "${branch.name}": it is the project's empty default branch, and stays empty.`);
	}
	if (EARLIER_STEP_BRANCH_NAMES.includes(branch.name)) {
		throw new Error(`Refusing to change Neon branch "${branch.name}": it belongs to an earlier step. Use step-10 or step-10-dev.`);
	}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class NeonApi {
	// Plain fields, not constructor parameter properties: Node runs the db
	// scripts by stripping types, and it can't strip parameter properties.
	private readonly apiKey: string;
	private readonly projectId: string;
	private readonly fetchFn: typeof fetch;

	constructor(apiKey: string, projectId: string, fetchFn: typeof fetch = (input, init) => fetch(input, init)) {
		this.apiKey = apiKey;
		this.projectId = projectId;
		this.fetchFn = fetchFn;
	}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		// Neon answers 423 while another operation on the project is running, and
		// 429 when rate-limited. Both are worth a few short retries.
		for (let attempt = 0; ; attempt++) {
			const response = await this.fetchFn(`${API}/projects/${encodeURIComponent(this.projectId)}${path}`, {
				method,
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${this.apiKey}`,
					...(body ? { "Content-Type": "application/json" } : {}),
				},
				body: body ? JSON.stringify(body) : undefined,
			});
			if ((response.status === 423 || response.status === 429) && attempt < 10) {
				await sleep(1000 * (attempt + 1));
				continue;
			}
			if (!response.ok) {
				// The message never includes the API key: only the method, path and Neon's reply.
				throw new Error(`Neon API ${method} ${path} failed: ${response.status} ${await response.text()}`);
			}
			return (await response.json()) as T;
		}
	}

	async listBranches(): Promise<Branch[]> {
		return (await this.request<{ branches: Branch[] }>("GET", "/branches")).branches;
	}

	async getBranch(branchId: string): Promise<Branch> {
		return (await this.request<{ branch: Branch }>("GET", `/branches/${encodeURIComponent(branchId)}`)).branch;
	}

	async findBranch(name: string): Promise<Branch> {
		const branch = (await this.listBranches()).find((b) => b.name === name);
		if (!branch) throw new Error(`No Neon branch named "${name}" in this project.`);
		return branch;
	}

	/** Creates a test branch with its own compute, from the parent, expiring on its own. */
	async createTestBranch(name: string, parentId: string, now: Date): Promise<Branch> {
		if (!TEST_BRANCH_NAME.test(name)) throw new Error(`"${name}" isn't a test branch name.`);
		const created = await this.request<{ branch: Branch; operations: Operation[] }>("POST", "/branches", {
			branch: {
				name,
				parent_id: parentId,
				// Neon deletes it by itself if the run crashes before cleanup.
				expires_at: new Date(now.getTime() + TEST_BRANCH_LIFETIME_MS).toISOString().replace(/\.\d{3}Z$/, "Z"),
			},
			endpoints: [{ type: "read_write" }],
		});
		await this.waitForOperations(created.operations);
		return created.branch;
	}

	/** The ONLY delete in this step. Re-reads the branch and checks the guard first. */
	async deleteTestBranch(branchId: string): Promise<void> {
		const current = await this.getBranch(branchId);
		assertDeletableTestBranch(current);
		await this.request("DELETE", `/branches/${encodeURIComponent(current.id)}`);
	}

	/** The branch's main database and its owner role. By name: a branch may hold a second database, in any order. */
	async ownerDatabase(branchId: string): Promise<{ database: string; owner: string }> {
		const { databases } = await this.request<{ databases: { name: string; owner_name: string }[] }>(
			"GET",
			`/branches/${encodeURIComponent(branchId)}/databases`,
		);
		const main = databases.find((d) => d.name === MAIN_DATABASE);
		if (!main) throw new Error(`This Neon branch has no database named "${MAIN_DATABASE}".`);
		return { database: main.name, owner: main.owner_name };
	}

	/**
	 * The owner's direct (not pooled) connection string. Holds a password: never log it.
	 *
	 * Migrations need a direct connection, because their lock belongs to one
	 * session, and so does Hyperdrive, which does its own pooling. Neon's API
	 * gives the pooler's host unless it is told not to.
	 */
	async ownerConnectionString(branchId: string): Promise<string> {
		const { database, owner } = await this.ownerDatabase(branchId);
		const query = new URLSearchParams({ branch_id: branchId, database_name: database, role_name: owner, pooled: "false" });
		const url = new URL((await this.request<{ uri: string }>("GET", `/connection_uri?${query}`)).uri);
		if (url.hostname.split(".")[0]?.endsWith("-pooler")) throw new Error("Neon returned its pooler's host, but this needs the direct one.");
		// Neon gives sslmode=require. pg 8 already treats that as verify-full
		// (check the certificate and host name), but pg 9 will weaken it, so say
		// verify-full outright. The reader's URL is built from this one.
		url.searchParams.set("sslmode", "verify-full");
		return url.toString();
	}

	async waitForOperations(operations: Operation[]): Promise<void> {
		for (const operation of operations) {
			for (let attempt = 0; ; attempt++) {
				const { operation: current } = await this.request<{ operation: Operation }>(
					"GET",
					`/operations/${encodeURIComponent(operation.id)}`,
				);
				if (current.status === "finished" || current.status === "skipped") break;
				if (["failed", "error", "cancelled"].includes(current.status) || attempt >= 120) {
					throw new Error(`Neon operation ${operation.id} ended as "${current.status}".`);
				}
				await sleep(1000);
			}
		}
	}
}

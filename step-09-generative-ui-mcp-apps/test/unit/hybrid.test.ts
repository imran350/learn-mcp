import { describe, expect, it } from "vitest";
import { codesIn, mergeRanks } from "../../src/search/hybrid.ts";

describe("the codes in a text", () => {
	it("are words with both a letter and a digit, in small letters, each once", () => {
		expect(codesIn("Do we have PO-3103, the 500mm film or A4 (a4) paper?")).toEqual(["po-3103", "500mm", "a4"]);
	});

	it("are not plain words or numbers, which are usually quantities", () => {
		expect(codesIn("Something for 50 parcels, 20-30 kg each, for a well-known shop")).toEqual([]);
	});
});

describe("one list from two", () => {
	const named = (...names: string[]) => names.map((name) => ({ name }));

	it("puts what both searches found first, then takes the best of each in turn, the code first", () => {
		expect(mergeRanks(named("Film", "Bin"), named("Tape", "Bin", "Box"))).toEqual([
			{ name: "Bin", foundBy: "both" },
			{ name: "Film", foundBy: "code" },
			{ name: "Tape", foundBy: "meaning" },
			{ name: "Box", foundBy: "meaning" },
		]);
	});

	it("keeps the order by meaning when there is no code", () => {
		expect(mergeRanks([], named("Tape", "Box"))).toEqual([{ name: "Tape", foundBy: "meaning" }, { name: "Box", foundBy: "meaning" }]);
	});
});

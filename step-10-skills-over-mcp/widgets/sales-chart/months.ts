/** One column of the chart. */
export interface Month {
	/** YYYY-MM */
	month: string;
	orders: number;
	revenue: number;
}

/**
 * Every month from the first to the last. A month without orders isn't in the
 * tool's answer, and a chart that left it out would hide the gap.
 */
export function everyMonth(found: Month[]): Month[] {
	const months: Month[] = [];
	const last = found.at(-1)?.month ?? "";
	// Text in this form sorts like the dates themselves.
	for (let month = found[0]?.month ?? "9999-99"; month <= last; month = after(month)) {
		months.push(found.find((one) => one.month === month) ?? { month, orders: 0, revenue: 0 });
	}
	return months;
}

function after(month: string): string {
	const [year = 0, number = 0] = month.split("-").map(Number);
	return number === 12 ? `${String(year + 1).padStart(4, "0")}-01` : `${month.slice(0, 4)}-${String(number + 1).padStart(2, "0")}`;
}

/** Clean numbers for the scale: 0, then even steps, up to the first one that is at least the highest value. */
export function scale(highest: number): number[] {
	if (highest <= 0) return [0];
	const rough = highest / 3;
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = ([1, 2, 2.5, 5].find((size) => size * power >= rough) ?? 10) * power;
	const ticks = [0];
	while ((ticks.at(-1) ?? 0) < highest) ticks.push(ticks.length * step);
	return ticks;
}

/** How thick a column is, in a space this wide: never a solid block, and never without a gap. */
export const thickness = (space: number): number => Math.max(1, Math.min(24, space - Math.max(2, space * 0.3)));

/** Of how many months one gets a name, so that the names don't touch. */
export const namedEvery = (space: number): number => Math.max(1, Math.ceil(36 / space));

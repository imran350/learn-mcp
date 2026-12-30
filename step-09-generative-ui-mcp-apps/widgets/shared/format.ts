/** The locale if the browser knows it. An app may send anything, and Intl throws on a bad one. */
function known(locale: string | undefined): string | undefined {
	try {
		return Intl.getCanonicalLocales(locale)[0];
	} catch {
		return undefined;
	}
}

/** Numbers and dates as the user's app writes them. No currency, because none is recorded with an order. */
export function formats(locale?: string) {
	const use = known(locale);
	const amount = new Intl.NumberFormat(use, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	const count = new Intl.NumberFormat(use);
	const short = new Intl.NumberFormat(use, { notation: "compact", maximumFractionDigits: 1 });
	// In UTC, or a user west of London sees the day before.
	const day = new Intl.DateTimeFormat(use, { dateStyle: "medium", timeZone: "UTC" });
	const month = new Intl.DateTimeFormat(use, { month: "short", year: "numeric", timeZone: "UTC" });
	const monthOnly = new Intl.DateTimeFormat(use, { month: "short", timeZone: "UTC" });
	return {
		amount: (value: number): string => amount.format(value),
		count: (value: number): string => count.format(value),
		/** For an axis, such as 600K. */
		short: (value: number): string => short.format(value),
		/** From YYYY-MM-DD. Anything else is shown as it came. */
		day: (text: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? day.format(new Date(text)) : text),
		/** Both from YYYY-MM. */
		month: (text: string): string => month.format(new Date(`${text}-01`)),
		monthOnly: (text: string): string => monthOnly.format(new Date(`${text}-01`)),
	};
}

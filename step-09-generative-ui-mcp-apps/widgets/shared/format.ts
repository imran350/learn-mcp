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
	// In UTC, or a user west of London sees the day before.
	const day = new Intl.DateTimeFormat(use, { dateStyle: "medium", timeZone: "UTC" });
	return {
		amount: (value: number): string => amount.format(value),
		/** From YYYY-MM-DD. Anything else is shown as it came. */
		day: (text: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? day.format(new Date(text)) : text),
	};
}

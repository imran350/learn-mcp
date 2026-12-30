/** Every widget: a folder in widgets/, built into one page in dist/widgets. */
export const WIDGETS = ["order-form", "orders-table", "sales-chart"] as const;
export type WidgetName = (typeof WIDGETS)[number];

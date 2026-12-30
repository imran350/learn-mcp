/** Every widget: a folder in widgets/, built into one page in dist/widgets. */
export const WIDGETS = ["orders-table"] as const;
export type WidgetName = (typeof WIDGETS)[number];

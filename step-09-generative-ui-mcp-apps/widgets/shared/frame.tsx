import type { ReactNode } from "react";
import type { ToolView } from "./use-tool-view.ts";

/** A short message in place of data. */
export function Notice({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<div className="notice" role="status">
			<p className="notice-title">{title}</p>
			{children && <p className="quiet">{children}</p>}
		</div>
	);
}

/** Grey bars while the tool runs. They also give the page a height: an app may hide a page that has none. */
function Loading({ label }: { label: string }) {
	return (
		<div className="loading" role="status" aria-label={`Loading ${label}`}>
			{[72, 100, 100, 100, 88].map((width, row) => (
				<span key={row} style={{ width: `${width}%` }} />
			))}
		</div>
	);
}

/**
 * Around every widget: keeps it clear of the phone's edges and shows something
 * sensible whatever happens. The widget only has to draw its data.
 */
export function Frame<T>({ view, context, label, children }: Omit<ToolView<T>, "app"> & { label: string; children: (data: T) => ReactNode }) {
	const { top = 0, right = 0, bottom = 0, left = 0 } = context.safeAreaInsets ?? {};
	return (
		<main className="frame" lang={context.locale} style={{ padding: `${top + 12}px ${right + 12}px ${bottom + 12}px ${left + 12}px` }}>
			{view.state === "loading" && <Loading label={label} />}
			{view.state === "cancelled" && <Notice title="This was stopped before it finished.">Ask again in the chat to see the {label}.</Notice>}
			{/* The reason is in the chat: a tool's error is written for the model, which then explains it. */}
			{view.state === "failed" && <Notice title={`The ${label} can't be shown.`}>The chat may say why. You can also ask again there.</Notice>}
			{view.state === "ready" && children(view.data)}
		</main>
	);
}

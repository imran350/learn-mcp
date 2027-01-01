import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Notice } from "./frame.tsx";
import "./styles.css";

/** Without this, a bug while drawing leaves an empty box and no hint of what happened. */
class CatchCrash extends Component<{ children: ReactNode }, { crashed: boolean }> {
	override state = { crashed: false };

	static getDerivedStateFromError() {
		return { crashed: true };
	}

	override render() {
		if (!this.state.crashed) return this.props.children;
		return <Notice title="This view stopped working.">The answer is also in the chat as text.</Notice>;
	}
}

/** Draws a widget into its page. */
export function mount(widget: ReactNode): void {
	const root = document.getElementById("root");
	if (!root) throw new Error('The page has no element with id="root".');
	createRoot(root).render(<CatchCrash>{widget}</CatchCrash>);
}

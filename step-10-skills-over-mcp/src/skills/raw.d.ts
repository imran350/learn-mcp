/** Vite's `?raw`: the file's text, put into the Worker's bundle when it is built. */
declare module "*.md?raw" {
	const text: string;
	export default text;
}

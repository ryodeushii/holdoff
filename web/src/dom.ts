export function node<T extends HTMLElement = HTMLElement>(selector: string) {
	const el = document.querySelector<T>(selector);
	if (!el) throw new Error(selector);
	return el;
}

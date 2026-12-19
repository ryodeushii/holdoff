/** Place a popover under the control that opens it, inside the viewport. */
export function placeMenu(invoker: HTMLElement, panel: HTMLElement) {
	const rect = invoker.getBoundingClientRect();
	const right = rect.left + rect.width / 2 > innerWidth / 2;
	panel.style.top = `${Math.round(rect.bottom + 4)}px`;
	panel.style.left = right ? "auto" : `${Math.round(Math.max(4, rect.left))}px`;
	panel.style.right = right
		? `${Math.round(Math.max(4, innerWidth - rect.right))}px`
		: "auto";
}

/** A menu of commands: it opens under its button and closes after a command. */
export function menu(invoker: HTMLButtonElement, panel: HTMLElement) {
	panel.addEventListener("beforetoggle", (event) => {
		if ((event as ToggleEvent).newState === "open") placeMenu(invoker, panel);
	});
	panel.addEventListener("click", (event) => {
		if (event.target instanceof Element && event.target.closest("button"))
			panel.hidePopover();
	});
}

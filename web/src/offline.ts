type InstallPrompt = Event & { prompt(): Promise<unknown> };

function bindInstallButton(button: HTMLButtonElement): void {
	let pending: InstallPrompt | undefined;
	const hide = () => {
		pending = undefined;
		button.hidden = true;
	};

	window.addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		pending = event as InstallPrompt;
		button.hidden = false;
	});
	window.addEventListener("appinstalled", hide);
	button.addEventListener("click", async () => {
		const request = pending;
		if (!request) return;
		hide();
		try {
			await request.prompt();
		} catch (error) {
			console.warn("Could not open the Open Hantek install prompt", error);
		}
	});
}

async function registerOffline(status: HTMLElement | null): Promise<void> {
	const announce = (message: string) => {
		if (!status) return;
		status.hidden = false;
		status.textContent = message;
	};
	announce("Preparing offline access…");
	try {
		const scope = new URL(import.meta.env.BASE_URL, document.baseURI);
		const registration = await navigator.serviceWorker.register(
			new URL("open-hantek-sw.js", scope).href,
			{ scope: scope.href, updateViaCache: "none" },
		);
		if (!status) return;
		function statusForRegistration() {
			if (registration.waiting && registration.active)
				announce(
					"Update ready. Stop capture and output, then close all app tabs to switch versions.",
				);
			else if (registration.active?.state === "activated")
				announce("Available offline");
			else if (
				!registration.installing &&
				!registration.waiting &&
				!registration.active
			)
				announce("Offline access unavailable");
		}
		function watch() {
			const worker =
				registration.installing ?? registration.waiting ?? registration.active;
			if (
				worker &&
				worker.state !== "activated" &&
				worker.state !== "redundant"
			)
				worker.addEventListener("statechange", statusForRegistration);
			statusForRegistration();
		}
		registration.addEventListener("updatefound", watch);
		watch();
	} catch (error) {
		announce("Offline access unavailable");
		console.warn("Could not prepare Open Hantek for offline use", error);
	}
}

if (
	import.meta.env.PROD &&
	window.isSecureContext &&
	"serviceWorker" in navigator
) {
	const install = document.querySelector<HTMLButtonElement>("#install-app");
	if (install) bindInstallButton(install);
	void registerOffline(document.querySelector<HTMLElement>("#offline-status"));
}

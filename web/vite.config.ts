import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

const installAssets = [
	"manifest.webmanifest",
	"open-hantek.svg",
	"open-hantek-192.png",
	"open-hantek-512.png",
];

const worker = `
const scope = new URL(self.registration.scope);
const index = new URL("index.html", scope);
const cachePrefix = "open-hantek:precache:" + encodeURIComponent(scope.href) + ":";
const cacheName = cachePrefix + revision;
const assets = new Map(precache.map(([file, integrity]) => [new URL(file, scope).href, integrity]));

self.addEventListener("install", (event) => {
	event.waitUntil((async () => {
		const cache = await caches.open(cacheName);
		try {
			// Check deployed bytes so a partial deployment or HTML fallback can't poison the cache.
			await cache.addAll(Array.from(assets, ([url, integrity]) => new Request(url, {
				cache: "reload", mode: "same-origin", redirect: "error", integrity,
			})));
		} catch (error) {
			await caches.delete(cacheName);
			throw error;
		}
	})());
});

// Keep the default waiting lifecycle: do not take control of a running workstation.
self.addEventListener("activate", (event) => {
	event.waitUntil((async () => {
		const keys = await caches.keys();
		await Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
			.map((key) => caches.delete(key)));
	})());
});

function isAppPage(url) {
	return url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === index.pathname);
}

async function serve(request, url, clientId) {
	if (clientId) {
		const client = await self.clients.get(clientId);
		if (!client || !isAppPage(new URL(client.url))) return fetch(request);
	}
	const response = await caches.match(url, { cacheName }).catch(() => undefined);
	return response ?? fetch(request);
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET" || request.headers.has("range")) return;
	const url = new URL(request.url);
	if (request.mode === "navigate") {
		// Serve shell and hashed assets from the same revision, even while online.
		if (isAppPage(url)) event.respondWith(serve(request, scope.href));
	} else if (event.clientId && assets.has(url.href)) {
		event.respondWith(serve(request, url.href, event.clientId));
	}
});
`;

function offlinePrecache(): Plugin {
	return {
		name: "vite-plugin-open-hantek-offline",
		apply: "build",
		writeBundle({ dir }, bundle) {
			if (!dir || !bundle["index.html"])
				this.error("Offline build requires index.html in an output directory");
			const files = [...Object.keys(bundle), ...installAssets].sort();
			const entries = files.map((file) => {
				const bytes = readFileSync(join(dir, file));
				const digest = createHash("sha256").update(bytes).digest("base64");
				// Fetch the directory URL; hosts may redirect index.html to it.
				return [file === "index.html" ? "./" : `./${file}`, `sha256-${digest}`];
			});
			const precache = JSON.stringify(entries);
			const revision = createHash("sha256")
				.update(precache)
				.update(worker)
				.digest("hex");
			writeFileSync(
				join(dir, "open-hantek-sw.js"),
				`const revision = ${JSON.stringify(revision)};\nconst precache = ${precache};\n${worker}`,
			);
		},
	};
}

export default defineConfig({ base: "./", plugins: [offlinePrecache()] });

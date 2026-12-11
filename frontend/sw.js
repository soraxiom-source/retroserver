const CACHE = "retroserver-shell-10";
const OFFLINE = "retroserver-offline-4.2.3";
const SHELL = ["/", "/assets/style.css?v=10", "/assets/app.js?v=10", "/assets/saves.js?v=10",
  "/assets/emulator.js?v=10", "/assets/player.js?v=10", "/assets/ui.js?v=10", "/assets/manifest.webmanifest", "/assets/icon.svg",
  "/assets/icon-192.png", "/assets/icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname === "/api/library") {
    event.respondWith(networkThenCatalog(request));
  } else if (url.pathname.startsWith("/rom/") || url.pathname.startsWith("/emulator/")) {
    event.respondWith(caches.open(OFFLINE).then(async cache => (await cache.match(request)) || fetch(request)));
  } else if (request.mode === "navigate" || SHELL.includes(url.pathname + url.search)) {
    event.respondWith(fetch(request).catch(() => caches.match(request.mode === "navigate" ? "/" : request)));
  }
});

async function networkThenCatalog(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      try { await cache.put(request, response.clone()); }
      catch { /* Full or unavailable cache must not prevent online browsing. */ }
    }
    return response;
  } catch {
    return (await cache.match(request)) || Response.error();
  }
}

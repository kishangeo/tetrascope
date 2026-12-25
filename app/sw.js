/* Offline cache for the workbench (network first, cache fallback).
 * GENERATED from tools/sw.template.js by tools/build_definitions.py - do not
 * edit app/sw.js by hand. The cache name embeds the package version and a hash
 * of every cached file, so any change to the app invalidates old caches. */
const CACHE = 'ohara-workbench-0.20.0-e5694795e105';
const SHELL = [
  "./",
  "./apple.css",
  "./boot.js",
  "./cloud.js",
  "./colors.js",
  "./config.js",
  "./csv.js",
  "./datasets.js",
  "./definitions.js",
  "./icon.svg",
  "./index.html",
  "./labels.js",
  "./manifest.webmanifest",
  "./manual.html",
  "./ohara.js",
  "./petro.js",
  "./png.js",
  "./render2d.js",
  "./render3d.js",
  "./tetrascope-icon.svg",
  "./tetrascope-logo.svg",
  "./tetrascope_template.csv",
  "./ui.js",
  "./vendor/qrcode-1.0.0.min.js",
  "./xlsx.js"
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // one cache entry per file: share links differ only in the query string
  const key = url.origin + url.pathname;
  e.respondWith(fetch(e.request).then(res => {
    // keep only good responses: a 404 or 503 must not replace a cached file
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {});   // e.g. quota exceeded
    }
    return res;
  }).catch(() => caches.match(key).then(hit => hit ||
    (e.request.mode === 'navigate' ? caches.match('./index.html', {ignoreSearch: true}) : null)).then(r => r || Response.error())));
});

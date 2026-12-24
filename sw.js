/* Recovery Bench offline copy (11.60 and later). This file sits beside index.html on the class link, and the game registers it
   when a student taps Save for offline (or opens the game from a Home Screen icon).
   Online: the newest game loads from the internet and replaces the saved copy, so every visit updates it.
   Offline, or on a signal too weak to answer in 4 seconds: the saved copy opens.
   Scores and progress are not handled here. The game keeps them in the browser and sends them itself.
   All the bench games share one web address (codewnotwork.github.io), so this file only ever touches caches that start with "recovery-". */
const CACHE = 'recovery-offline-1';
const HOME = self.registration.scope;
const WAIT = 4000;
const isFont = url => /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url);

/* The newest game, saved. Throws on anything that isn't the whole game (an error page, a sign-in page, a cut-off download), so the
   saved copy is never replaced by something that won't run. */
async function newest(cache) {
  const res = await fetch(HOME, { cache: 'no-cache' });
  const html = await res.text();
  if (!res.ok || !html.includes('<title>Recovery Bench') || !html.trimEnd().endsWith('</html>')) throw new Error('not the game');
  const page = () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  await cache.put(HOME, page());
  return page();
}

async function keep(cache, url) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error(url);
  await cache.put(url, res.clone());
  return res;
}

/* The lettering. The game still runs without it, in the device's own font. */
async function saveFonts(cache) {
  const html = await (await cache.match(HOME)).text();
  const link = html.match(/https:\/\/fonts\.googleapis\.com\/css2[^"]+/);
  if (!link) return;
  const css = await (await keep(cache, link[0])).text();
  const latin = css.split('/*').filter(part => /^ latin \*\//.test(part)).join('') || css;
  const files = [...new Set(latin.match(/https:\/\/fonts\.gstatic\.com\/[^)'"]+/g) || [])];
  await Promise.all(files.map(url => keep(cache, url)));
}

async function openGame(event) {
  const cache = await caches.open(CACHE), saved = await cache.match(HOME), net = newest(cache);
  event.waitUntil(net.catch(() => {}));
  if (!saved) return net.catch(() => fetch(event.request));
  return Promise.race([net, new Promise(done => setTimeout(done, WAIT, saved))]).catch(() => saved);
}

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await newest(cache);
  await saveFonts(cache).catch(() => {});
  await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('recovery-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener('fetch', event => {
  const { method, mode, url } = event.request, plain = url.split(/[?#]/)[0];
  if (method !== 'GET') return;
  if (mode === 'navigate' && (plain === HOME || plain === HOME + 'index.html')) event.respondWith(openGame(event));
  else if (isFont(url)) event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(url) || keep(cache, url);
  })());
});

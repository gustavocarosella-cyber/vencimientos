// Service worker: la app abre aunque no haya señal (muestra la última versión guardada).
// Siempre pide la versión más nueva al servidor (sin usar la memoria del navegador),
// así nunca queda una mezcla de archivos viejos y nuevos.
const CACHE = 'vencimientos-v43';
const ARCHIVOS = ['./', './index.html', './styles.css', './app.js', './config.js', './manifest.json', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== COMPARTIDO).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// "Compartir → Vtos GLC" (Android): Android manda los archivos acá; se guardan un momento
// y se abre la app, que pregunta a qué vencimiento adjuntarlos.
const COMPARTIDO = 'vtos-compartido';
async function recibirCompartido(req) {
  const datos = await req.formData();
  await caches.delete(COMPARTIDO);
  const c = await caches.open(COMPARTIDO);
  const archivos = datos.getAll('archivos').filter((f) => f && typeof f !== 'string' && f.size);
  await Promise.all(archivos.map((f, i) => c.put(`./compartido/${i}`,
    new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Nombre': encodeURIComponent(f.name || `archivo-${i + 1}`) } }))));
  const texto = ['title', 'text', 'url'].map((k) => datos.get(k)).filter((x) => typeof x === 'string' && x.trim()).join('\n');
  await c.put('./compartido/meta', new Response(JSON.stringify({ n: archivos.length, texto, cuando: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
  return Response.redirect('./?compartido=1', 303);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/compartir')) {
    e.respondWith(recibirCompartido(e.request).catch(() => Response.redirect('./?compartido=error', 303)));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // Supabase va directo a la red
  e.respondWith(
    fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' })
      .then((r) => {
        if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});

// Avisos push: llegan aunque la app esté cerrada
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Vtos GLC', body: e.data?.text() ?? '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Vtos GLC', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag,
    icon: './icons/icon-192.png', badge: './icons/badge-96.png', data: { url: d.url || './' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const destino = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
    const w = ws.find((c) => c.url.startsWith(self.registration.scope));
    return w ? w.focus() : self.clients.openWindow(destino);
  }));
});

// Service worker: guarda as telas e scripts para a guarnição abrir o app mesmo sem internet.
// Rede primeiro (sempre a versão mais nova); cache só quando a rede falha. Dados do Supabase nunca vão para o cache.
const CACHE = 'despacho-v5';
const CACHE_MAPA = 'despacho-mapa-v1';
const LIMITE_AZULEJOS = 1500;

// Azulejos do mapa já vistos ficam guardados (limite para não encher o aparelho)
async function guardarAzulejo(req, resp) {
  try {
    const c = await caches.open(CACHE_MAPA);
    await c.put(req, resp);
    const chaves = await c.keys();
    for (let i = 0; i < chaves.length - LIMITE_AZULEJOS; i++) await c.delete(chaves[i]);
  } catch { /* ignora */ }
}

const ARQUIVOS = [
  '/', '/index.html', '/guarnicao', '/guarnicao.html', '/central', '/central.html',
  '/css/estilo.css', '/js/supa.js', '/js/erros.js', '/js/fila.js', '/js/regras.js', '/js/mapa.js',
  '/js/guarnicao.js', '/js/central.js', '/js/gestao-modulos.js', '/css/central.css', '/icone.svg', '/manifest.json',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(ARQUIVOS.map((a) => c.add(a)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== CACHE_MAPA).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const ehApp = url.origin === location.origin && !url.pathname.startsWith('/api/');
  const ehCdn = url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'unpkg.com';
  const ehMapa = url.hostname.endsWith('tile.openstreetmap.org') || url.hostname === 'server.arcgisonline.com';
  if (!ehApp && !ehCdn && !ehMapa) return;
  e.respondWith((async () => {
    const cache = await caches.open(ehMapa ? CACHE_MAPA : CACHE);
    try {
      const resp = await fetch(req);
      if (resp.ok && ehMapa) guardarAzulejo(req, resp.clone());
      else if (resp.ok) cache.put(req, resp.clone()).catch(() => {});
      return resp;
    } catch {
      const salvo = await cache.match(req, { ignoreSearch: ehApp });
      if (salvo) return salvo;
      throw new Error('sem rede e sem cache');
    }
  })());
});

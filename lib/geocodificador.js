// Geocodificação com provedor trocável por variável de ambiente.
// GEOCODER_PROVIDER = nominatim (padrão) | mapbox | google ; GEOCODER_API_KEY para mapbox/google.
// Nominatim: no máximo 1 pedido por segundo e cache em memória (política de uso do OpenStreetMap).

const cache = new Map();
const LIMITE_CACHE = 500;
let fila = Promise.resolve();
let ultimoPedido = 0;

function lerCache(chave) {
  const item = cache.get(chave);
  if (!item) return null;
  if (Date.now() - item.em > 24 * 3600 * 1000) { cache.delete(chave); return null; }
  cache.delete(chave); cache.set(chave, item); // LRU simples
  return item.valor;
}

function gravarCache(chave, valor) {
  cache.set(chave, { valor, em: Date.now() });
  if (cache.size > LIMITE_CACHE) cache.delete(cache.keys().next().value);
}

// Garante intervalo mínimo entre pedidos ao Nominatim (por instância da função)
function aguardarVez(intervaloMs) {
  const vez = fila.then(async () => {
    const espera = ultimoPedido + intervaloMs - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimoPedido = Date.now();
  });
  fila = vez.catch(() => {});
  return vez;
}

async function buscarJson(url, cabecalhos = {}) {
  const r = await fetch(url, { headers: { Accept: 'application/json', ...cabecalhos } });
  if (!r.ok) throw new Error(`Geocodificador respondeu ${r.status}`);
  return r.json();
}

const nominatim = {
  async buscar(q, env) {
    await aguardarVez(1100);
    const p = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: '6', countrycodes: 'br', 'accept-language': 'pt-BR' });
    if (env.GEOCODER_VIEWBOX) { p.set('viewbox', env.GEOCODER_VIEWBOX); p.set('bounded', '0'); }
    if (env.NOMINATIM_EMAIL) p.set('email', env.NOMINATIM_EMAIL);
    const base = env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
    const dados = await buscarJson(`${base}/search?${p}`, { 'User-Agent': 'despacho-cobom/1.0' });
    return dados.map((d) => ({ rotulo: d.display_name, lat: Number(d.lat), lng: Number(d.lon) }));
  },
  async reverso(lat, lng, env) {
    await aguardarVez(1100);
    const p = new URLSearchParams({ lat, lon: lng, format: 'jsonv2', 'accept-language': 'pt-BR', zoom: '18' });
    if (env.NOMINATIM_EMAIL) p.set('email', env.NOMINATIM_EMAIL);
    const base = env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
    const d = await buscarJson(`${base}/reverse?${p}`, { 'User-Agent': 'despacho-cobom/1.0' });
    return d && d.display_name ? [{ rotulo: d.display_name, lat: Number(d.lat), lng: Number(d.lon) }] : [];
  },
};

const mapbox = {
  async buscar(q, env) {
    const p = new URLSearchParams({ access_token: env.GEOCODER_API_KEY, country: 'br', language: 'pt', limit: '6' });
    if (env.MAPA_CENTRO) { const [lat, lng] = env.MAPA_CENTRO.split(','); p.set('proximity', `${lng},${lat}`); }
    const d = await buscarJson(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json?${p}`);
    return (d.features || []).map((f) => ({ rotulo: f.place_name, lat: f.center[1], lng: f.center[0] }));
  },
  async reverso(lat, lng, env) {
    const p = new URLSearchParams({ access_token: env.GEOCODER_API_KEY, language: 'pt', limit: '1' });
    const d = await buscarJson(`https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?${p}`);
    return (d.features || []).map((f) => ({ rotulo: f.place_name, lat: f.center[1], lng: f.center[0] }));
  },
};

const google = {
  async buscar(q, env) {
    const p = new URLSearchParams({ address: q, key: env.GEOCODER_API_KEY, region: 'br', language: 'pt-BR' });
    const d = await buscarJson(`https://maps.googleapis.com/maps/api/geocode/json?${p}`);
    return (d.results || []).slice(0, 6).map((r) => ({ rotulo: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng }));
  },
  async reverso(lat, lng, env) {
    const p = new URLSearchParams({ latlng: `${lat},${lng}`, key: env.GEOCODER_API_KEY, language: 'pt-BR' });
    const d = await buscarJson(`https://maps.googleapis.com/maps/api/geocode/json?${p}`);
    return (d.results || []).slice(0, 1).map((r) => ({ rotulo: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng }));
  },
};

const PROVEDORES = { nominatim, mapbox, google };

export function provedor(env = process.env) {
  const nome = (env.GEOCODER_PROVIDER || 'nominatim').toLowerCase();
  const p = PROVEDORES[nome];
  if (!p) throw new Error(`GEOCODER_PROVIDER inválido: ${nome}`);
  if (nome !== 'nominatim' && !env.GEOCODER_API_KEY) throw new Error(`GEOCODER_API_KEY é obrigatória para ${nome}`);
  return { nome, ...p };
}

export async function geocodificar({ q, lat, lng }, env = process.env) {
  const p = provedor(env);
  const chave = q ? `${p.nome}|q|${q.trim().toLowerCase()}` : `${p.nome}|r|${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`;
  const emCache = lerCache(chave);
  if (emCache) return emCache;
  const resultado = q ? await p.buscar(q.trim(), env) : await p.reverso(lat, lng, env);
  gravarCache(chave, resultado);
  return resultado;
}

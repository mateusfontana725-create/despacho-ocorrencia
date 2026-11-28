// Busca de endereço com provedor trocável por variável de ambiente.
//
// GEOCODER_PROVIDER:
//   osm (padrão)  -> gratuito: Photon + Nominatim (OpenStreetMap). Bom para ruas; o número da casa
//                    muitas vezes não existe no mapa: nesse caso o resultado vem marcado "aproximado"
//                    (gota na rua, com o número digitado no texto) para o atendente ajustar.
//   google        -> Google Geocoding (precisa de GEOCODER_API_KEY). Número da casa preciso.
//   mapbox        -> Mapbox (precisa de GEOCODER_API_KEY).
//
// Sempre, em qualquer provedor:
//   - CEP (8 dígitos) é resolvido pelos Correios (BrasilAPI / ViaCEP)
//   - coordenada digitada ("-25.43, -49.27") vai direto para o mapa
import {
  detectarCep, detectarCoordenada, separarNumero, deduplicar, ordenar, resultado, siglaUf,
  ehLinkGoogleMaps, coordenadaDoLink, nomeDoLink,
} from './endereco.js';

const cache = new Map();
const LIMITE_CACHE = 800;
let filaNominatim = Promise.resolve();
let ultimoNominatim = 0;
const AGENTE = 'despacho-cobom/1.0';

function lerCache(chave) {
  const item = cache.get(chave);
  if (!item) return null;
  if (Date.now() - item.em > 24 * 3600 * 1000) { cache.delete(chave); return null; }
  cache.delete(chave); cache.set(chave, item);
  return item.valor;
}
function gravarCache(chave, valor) {
  cache.set(chave, { valor, em: Date.now() });
  if (cache.size > LIMITE_CACHE) cache.delete(cache.keys().next().value);
}

// Nominatim: no máximo 1 pedido por segundo (por instância)
function vezNominatim() {
  const vez = filaNominatim.then(async () => {
    const espera = ultimoNominatim + 1100 - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimoNominatim = Date.now();
  });
  filaNominatim = vez.catch(() => {});
  return vez;
}

async function json(url, cabecalhos = {}, ms = 7000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': AGENTE, ...cabecalhos }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${new URL(url).hostname} respondeu ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

function centro(env) {
  const [lat, lng] = String(env.MAPA_CENTRO || '-25.4284,-49.2733').split(',').map(Number);
  return { lat, lng };
}
// Paraná por padrão (só dá preferência, não exclui o resto do Brasil)
const viewbox = (env) => env.GEOCODER_VIEWBOX || '-54.62,-22.51,-48.02,-26.72';

// ------------------------------------------------------------------ CEP
async function buscarCep(cep, env, provedor) {
  let dados = null;
  try {
    const b = await json(`https://brasilapi.com.br/api/cep/v2/${cep}`);
    dados = { rua: b.street, bairro: b.neighborhood, cidade: b.city, uf: b.state,
      lat: Number(b.location?.coordinates?.latitude), lng: Number(b.location?.coordinates?.longitude) };
  } catch { /* tenta ViaCEP */ }
  if (!dados || !dados.cidade) {
    const v = await json(`https://viacep.com.br/ws/${cep}/json/`);
    if (v.erro) return [];
    dados = { rua: v.logradouro, bairro: v.bairro, cidade: v.localidade, uf: v.uf, lat: NaN, lng: NaN };
  }
  const cepFmt = `${cep.slice(0, 5)}-${cep.slice(5)}`;
  // Sem coordenada nos Correios: localiza a rua (ou a cidade) no mapa
  if (!Number.isFinite(dados.lat) || !Number.isFinite(dados.lng) || (dados.lat === 0 && dados.lng === 0)) {
    const consulta = [dados.rua, dados.bairro, dados.cidade, dados.uf].filter(Boolean).join(', ');
    const achados = await provedor.texto(consulta, env).catch(() => []);
    const p = achados[0];
    if (!p) return [];
    dados.lat = p.lat; dados.lng = p.lng;
  }
  return [{ ...resultado({ ...dados, cep: cepFmt, fonte: 'cep', tipo: 'cep' }), aproximado: false, dicaNumero: true }];
}

// ------------------------------------------------------------------ OpenStreetMap (gratuito)
function dePhoton(f, numeroDigitado) {
  const p = f.properties || {};
  const rua = p.street || (p.osm_key === 'highway' ? p.name : null);
  const nome = p.osm_key === 'highway' ? null : p.name;
  return resultado({
    rua, numero: p.housenumber, nome, bairro: p.district || p.locality, cidade: p.city || p.county,
    uf: siglaUf(p.state), cep: p.postcode, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0],
    numeroDigitado, fonte: 'osm', tipo: p.type,
  });
}

function deNominatim(d, numeroDigitado) {
  const a = d.address || {};
  const rua = a.road || a.pedestrian || a.footway || a.street;
  return resultado({
    rua, numero: a.house_number, nome: rua ? (d.name && d.name !== rua ? d.name : null) : d.name || d.display_name,
    bairro: a.suburb || a.neighbourhood || a.quarter, cidade: a.city || a.town || a.village || a.municipality,
    uf: siglaUf(a.state), cep: a.postcode, lat: d.lat, lng: d.lon, numeroDigitado, fonte: 'osm', tipo: d.type,
  });
}

async function photon(q, env, numeroDigitado) {
  const c = centro(env);
  const p = new URLSearchParams({ q, limit: '8', lat: c.lat, lon: c.lng, location_bias_scale: '0.3' });
  const d = await json(`${env.PHOTON_URL || 'https://photon.komoot.io'}/api/?${p}`);
  return (d.features || []).filter((f) => !f.properties?.countrycode || f.properties.countrycode === 'BR').map((f) => dePhoton(f, numeroDigitado));
}

async function nominatimLivre(q, env, numeroDigitado) {
  await vezNominatim();
  const p = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: '6', countrycodes: 'br', 'accept-language': 'pt-BR', viewbox: viewbox(env), bounded: '0' });
  if (env.NOMINATIM_EMAIL) p.set('email', env.NOMINATIM_EMAIL);
  const d = await json(`${env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org'}/search?${p}`);
  return d.map((x) => deNominatim(x, numeroDigitado));
}

async function nominatimEstruturado(rua, numero, resto, env) {
  await vezNominatim();
  const p = new URLSearchParams({ street: `${numero} ${rua}`, country: 'Brasil', format: 'jsonv2', addressdetails: '1', limit: '5', 'accept-language': 'pt-BR', viewbox: viewbox(env), bounded: '0' });
  const cidade = resto.split(/[,-]/).map((s) => s.trim()).filter(Boolean).pop();
  if (cidade && !/^\d/.test(cidade)) p.set('city', cidade);
  if (env.NOMINATIM_EMAIL) p.set('email', env.NOMINATIM_EMAIL);
  const d = await json(`${env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org'}/search?${p}`);
  return d.map((x) => deNominatim(x, numero));
}

const osm = {
  async texto(q, env) {
    const { rua, numero, resto } = separarNumero(q);
    const tarefas = [photon(q, env, numero)];
    if (numero) {
      tarefas.push(nominatimEstruturado(rua, numero, resto, env));
      tarefas.push(photon([rua, resto].filter(Boolean).join(', '), env, numero)); // a rua sem o número
    } else {
      tarefas.push(nominatimLivre(q, env, null));
    }
    const partes = await Promise.allSettled(tarefas);
    const todos = partes.flatMap((p) => (p.status === 'fulfilled' ? p.value : []));
    if (!todos.length && partes.every((p) => p.status === 'rejected')) throw partes[0].reason;
    return todos;
  },
  async reverso(lat, lng, env) {
    await vezNominatim();
    const p = new URLSearchParams({ lat, lon: lng, format: 'jsonv2', addressdetails: '1', 'accept-language': 'pt-BR', zoom: '18' });
    if (env.NOMINATIM_EMAIL) p.set('email', env.NOMINATIM_EMAIL);
    const d = await json(`${env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org'}/reverse?${p}`);
    return d && d.lat ? [{ ...deNominatim(d, null), lat: Number(lat), lng: Number(lng) }] : [];
  },
};

// ------------------------------------------------------------------ Google
function deGoogle(r, numeroDigitado) {
  const c = (tipo) => r.address_components.find((x) => x.types.includes(tipo));
  const exato = ['ROOFTOP', 'RANGE_INTERPOLATED'].includes(r.geometry.location_type) && c('street_number');
  return resultado({
    rua: c('route')?.long_name, numero: exato ? c('street_number')?.long_name : null,
    nome: c('route') ? null : r.formatted_address,
    bairro: c('sublocality_level_1')?.long_name || c('sublocality')?.long_name,
    cidade: c('administrative_area_level_2')?.long_name || c('locality')?.long_name,
    uf: c('administrative_area_level_1')?.short_name, cep: c('postal_code')?.long_name,
    lat: r.geometry.location.lat, lng: r.geometry.location.lng, numeroDigitado, fonte: 'google', tipo: r.types?.[0],
  });
}
async function googleGeocode(q, env) {
  const { numero } = separarNumero(q);
  const [o, s, l, n] = viewbox(env).split(',');
  const p = new URLSearchParams({ address: q, key: env.GEOCODER_API_KEY, region: 'br', language: 'pt-BR', components: 'country:BR', bounds: `${n},${o}|${s},${l}` });
  const d = await json(`https://maps.googleapis.com/maps/api/geocode/json?${p}`);
  if (d.status && !['OK', 'ZERO_RESULTS'].includes(d.status)) throw new Error(`Google Geocoding: ${d.status} ${d.error_message || ''}`);
  return (d.results || []).slice(0, 5).map((r) => deGoogle(r, numero));
}

// Sugestões enquanto digita, como no Google Maps (Places API "New"). Não trazem a coordenada:
// ela vem quando o atendente escolhe a sugestão (detalheGoogle, por place_id).
const tokenValido = (t) => (typeof t === 'string' && /^[A-Za-z0-9_-]{8,36}$/.test(t) ? t : undefined);

async function googleAutocomplete(q, env, sessao) {
  const c = centro(env);
  const r = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GEOCODER_API_KEY },
    body: JSON.stringify({
      input: q,
      languageCode: 'pt-BR',
      regionCode: 'br',
      includedRegionCodes: ['br'],
      locationBias: { circle: { center: { latitude: c.lat, longitude: c.lng }, radius: 50000 } },
      sessionToken: tokenValido(sessao),
    }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google Places: ${d.error?.status || r.status} ${d.error?.message || ''}`);
  return (d.suggestions || []).filter((s) => s.placePrediction).slice(0, 6).map((s) => {
    const p = s.placePrediction;
    return {
      principal: p.structuredFormat?.mainText?.text || p.text?.text,
      secundario: p.structuredFormat?.secondaryText?.text || '',
      rotulo: p.text?.text,
      endereco: p.structuredFormat?.mainText?.text || p.text?.text,
      lat: null, lng: null, place_id: p.placeId, aproximado: false, fonte: 'google', tipo: 'sugestao',
    };
  });
}

export async function detalheGoogle(placeId, env = process.env, sessao = undefined) {
  if (!env.GEOCODER_API_KEY) throw new Error('GEOCODER_API_KEY não configurada');
  const chave = `google|place|${placeId}`;
  const emCache = lerCache(chave);
  if (emCache) return emCache;
  const tk = tokenValido(sessao);
  const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=pt-BR${tk ? `&sessionToken=${tk}` : ''}`, {
    headers: { 'X-Goog-Api-Key': env.GEOCODER_API_KEY, 'X-Goog-FieldMask': 'location,formattedAddress,addressComponents,displayName,types' },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google Places: ${d.error?.status || r.status} ${d.error?.message || ''}`);
  const comp = (tipo) => (d.addressComponents || []).find((x) => x.types.includes(tipo));
  const ehEndereco = (d.types || []).some((t) => ['street_address', 'premise', 'subpremise', 'route'].includes(t));
  const res = resultado({
    rua: comp('route')?.longText, numero: comp('street_number')?.longText,
    nome: ehEndereco ? null : d.displayName?.text,
    bairro: comp('sublocality_level_1')?.longText || comp('sublocality')?.longText,
    cidade: comp('administrative_area_level_2')?.longText || comp('locality')?.longText,
    uf: comp('administrative_area_level_1')?.shortText, cep: comp('postal_code')?.longText,
    lat: d.location?.latitude, lng: d.location?.longitude, fonte: 'google', tipo: 'endereco',
  });
  const lista = [{ ...res, exato: Boolean(comp('street_number')) }];
  gravarCache(chave, lista);
  return lista;
}

const google = {
  async texto(q, env, sessao) {
    // Com número da casa, o Geocoding resolve direto (com coordenada); as sugestões completam a lista
    const temNumero = Boolean(separarNumero(q).numero);
    const [auto, geo] = await Promise.allSettled([
      googleAutocomplete(q, env, sessao),
      temNumero ? googleGeocode(q, env) : Promise.resolve([]),
    ]);
    if (auto.status === 'rejected' && geo.status === 'rejected') throw geo.reason;
    // Endereço completo com número: o resultado do Geocoding (já com coordenada) vem primeiro
    const g = geo.status === 'fulfilled' ? geo.value.filter((r) => !r.aproximado) : [];
    const a = auto.status === 'fulfilled' ? auto.value : [];
    return [...g.slice(0, 2), ...a];
  },
  async reverso(lat, lng, env) {
    const p = new URLSearchParams({ latlng: `${lat},${lng}`, key: env.GEOCODER_API_KEY, language: 'pt-BR' });
    const d = await json(`https://maps.googleapis.com/maps/api/geocode/json?${p}`);
    return (d.results || []).slice(0, 1).map((r) => ({ ...deGoogle(r, null), lat: Number(lat), lng: Number(lng) }));
  },
};

// ------------------------------------------------------------------ Mapbox
function deMapbox(f, numeroDigitado) {
  const ctx = (tipo) => (f.context || []).find((x) => x.id.startsWith(tipo));
  const ehEndereco = f.place_type?.includes('address');
  return resultado({
    rua: ehEndereco ? f.text : null, numero: ehEndereco ? f.address : null, nome: ehEndereco ? null : f.text,
    bairro: ctx('neighborhood')?.text || ctx('locality')?.text, cidade: ctx('place')?.text,
    uf: siglaUf(ctx('region')?.short_code?.replace('BR-', '') || ctx('region')?.text), cep: ctx('postcode')?.text,
    lat: f.center[1], lng: f.center[0], numeroDigitado, fonte: 'mapbox', tipo: f.place_type?.[0],
  });
}
const mapbox = {
  async texto(q, env) {
    const { numero } = separarNumero(q);
    const c = centro(env);
    const p = new URLSearchParams({ access_token: env.GEOCODER_API_KEY, country: 'br', language: 'pt', limit: '6', proximity: `${c.lng},${c.lat}` });
    const d = await json(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json?${p}`);
    return (d.features || []).map((f) => deMapbox(f, numero));
  },
  async reverso(lat, lng, env) {
    const p = new URLSearchParams({ access_token: env.GEOCODER_API_KEY, language: 'pt', limit: '1' });
    const d = await json(`https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?${p}`);
    return (d.features || []).map((f) => ({ ...deMapbox(f, null), lat: Number(lat), lng: Number(lng) }));
  },
};

const PROVEDORES = { osm, nominatim: osm, google, mapbox };

export function provedor(env = process.env) {
  const nome = (env.GEOCODER_PROVIDER || 'osm').toLowerCase();
  const p = PROVEDORES[nome];
  if (!p) throw new Error(`GEOCODER_PROVIDER inválido: ${nome}`);
  if ((nome === 'google' || nome === 'mapbox') && !env.GEOCODER_API_KEY) throw new Error(`GEOCODER_API_KEY é obrigatória para ${nome}`);
  return { nome: nome === 'nominatim' ? 'osm' : nome, ...p };
}

// Link curto do Google Maps (botão "Compartilhar"): segue os redirecionamentos até o link completo
async function resolverLinkCurto(url) {
  let atual = url;
  for (let i = 0; i < 6; i++) {
    if (coordenadaDoLink(atual)) return atual;
    const r = await fetch(atual, { redirect: 'manual', headers: { 'User-Agent': AGENTE } });
    const destino = r.headers.get('location');
    if (!destino) {
      // algumas respostas trazem o link final no corpo
      const corpo = await r.text().catch(() => '');
      const m = corpo.match(/https:\/\/www\.google\.[a-z.]+\/maps\/[^"'\s<]+/);
      return m ? m[0] : atual;
    }
    atual = new URL(destino, atual).href;
  }
  return atual;
}

async function deLinkGoogle(url, env, p) {
  const final = /maps\.app\.goo\.gl|goo\.gl\/maps/i.test(url) ? await resolverLinkCurto(url) : url;
  const c = coordenadaDoLink(final);
  if (!c) return [];
  const nome = nomeDoLink(final);
  const perto = await p.reverso(c.lat, c.lng, env).catch(() => []);
  const r0 = perto[0];
  const base = r0 ? { ...r0 } : resultado({ nome: `Coordenada ${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`, lat: c.lat, lng: c.lng });
  const principal = nome && r0 && !r0.principal.includes(nome) ? `${nome} — ${r0.principal}` : (nome || base.principal);
  return [{
    ...base, principal, rotulo: base.secundario ? `${principal} — ${base.secundario}` : principal,
    lat: c.lat, lng: c.lng, exato: true, aproximado: false, fonte: 'google-link', tipo: 'link',
  }];
}

/** Busca por texto (endereço, CEP, coordenada ou link do Google Maps) ou endereço de um ponto (lat/lng). */
export async function geocodificar({ q, lat, lng, sessao }, env = process.env) {
  const p = provedor(env);
  if (q) {
    const texto = q.trim();
    if (ehLinkGoogleMaps(texto)) return deLinkGoogle(texto, env, p);
    const coord = detectarCoordenada(texto);
    if (coord) return [{ ...resultado({ nome: `Coordenada ${coord.lat.toFixed(6)}, ${coord.lng.toFixed(6)}`, lat: coord.lat, lng: coord.lng, fonte: 'coordenada', tipo: 'coordenada' }) }];
    const chave = `${p.nome}|q|${texto.toLowerCase()}`;
    const emCache = lerCache(chave);
    if (emCache) return emCache;
    const cep = detectarCep(texto);
    let brutos = cep ? await buscarCep(cep, env, p) : await p.texto(texto, env, sessao);
    // Digitou endereço com número e veio um estabelecimento nesse número: oferece também o endereço puro
    if (!cep && separarNumero(texto).numero) {
      brutos = brutos.flatMap((r) => (r.endereco && r.endereco !== r.principal && !r.aproximado
        ? [{ ...r, principal: r.endereco, rotulo: r.secundario ? `${r.endereco} — ${r.secundario}` : r.endereco }, r]
        : [r]));
    }
    // Estabelecimento numa rua com o mesmo nome, mas sem o número digitado, só atrapalha: sai da lista
    brutos = brutos.filter((r) => !(r.aproximado && r.endereco && r.endereco !== r.principal));
    const comPonto = brutos.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng) && r.principal);
    const sugestoes = brutos.filter((r) => r.place_id && r.lat == null); // Google: coordenada vem ao escolher
    const lista = [...deduplicar(ordenar(comPonto, centro(env), Number(env.GEOCODER_RAIO_KM || 150))), ...sugestoes]
      .filter((r, i, todos) => !r.place_id || r.lat != null || !todos.slice(0, i).some((x) => x.lat != null && x.principal === r.principal))
      .slice(0, 8);
    gravarCache(chave, lista);
    return lista;
  }
  const chave = `${p.nome}|r|${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`;
  const emCache = lerCache(chave);
  if (emCache) return emCache;
  const lista = await p.reverso(lat, lng, env);
  gravarCache(chave, lista);
  return lista;
}

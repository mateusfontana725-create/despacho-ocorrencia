// GET /api/geocodificar?q=Rua X, 100      -> busca de endereço
// GET /api/geocodificar?lat=..&lng=..     -> endereço de uma coordenada (marcador arrastado)
import { geocodificar, detalheGoogle } from '../lib/geocodificador.js';
import { enviarJson, numero, consulta } from '../lib/http.js';

export default async function handler(req, res) {
  const { q, lat, lng, place_id: placeId, sessao } = consulta(req);
  try {
    if (placeId) return enviarJson(res, 200, { resultados: await detalheGoogle(String(placeId).slice(0, 300), process.env, sessao) }, 86400);
    if (q && String(q).trim().length >= 3) {
      return enviarJson(res, 200, { resultados: await geocodificar({ q: String(q).slice(0, 600), sessao }) }, 3600);
    }
    if (numero(lat) !== null && numero(lng) !== null) {
      return enviarJson(res, 200, { resultados: await geocodificar({ lat: numero(lat), lng: numero(lng) }) }, 3600);
    }
    return enviarJson(res, 400, { erro: 'Informe q (mínimo 3 letras) ou lat e lng.' });
  } catch (e) {
    return enviarJson(res, 502, { erro: 'Falha na busca de endereço: ' + e.message });
  }
}

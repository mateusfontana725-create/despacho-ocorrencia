// GET /api/rota?de=lat,lng&para=lat,lng -> { distancia_m, duracao_s, coordenadas: [[lat,lng], ...] }
// Usa OSRM (ROTA_URL). O servidor público do OSRM é só para testes; em produção use um próprio ou outro provedor.
import { enviarJson, consulta } from '../lib/http.js';

function ponto(txt) {
  const [lat, lng] = String(txt || '').split(',').map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

export default async function handler(req, res) {
  const q = consulta(req);
  const de = ponto(q.de);
  const para = ponto(q.para);
  if (!de || !para) return enviarJson(res, 400, { erro: 'Informe de=lat,lng e para=lat,lng.' });
  const base = process.env.ROTA_URL || 'https://router.project-osrm.org';
  try {
    const url = `${base}/route/v1/driving/${de.lng},${de.lat};${para.lng},${para.lat}?overview=full&geometries=geojson`;
    const r = await fetch(url, { headers: { 'User-Agent': 'despacho-cobom/1.0' } });
    if (!r.ok) throw new Error(`OSRM respondeu ${r.status}`);
    const d = await r.json();
    const rota = d.routes && d.routes[0];
    if (!rota) throw new Error('Nenhuma rota encontrada');
    return enviarJson(res, 200, {
      distancia_m: rota.distance,
      duracao_s: rota.duration,
      coordenadas: rota.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
    }, 120);
  } catch (e) {
    return enviarJson(res, 502, { erro: 'Falha ao calcular a rota: ' + e.message });
  }
}

// Entrega ao navegador só o que é público: URL do Supabase e a chave anon (publishable).
import { enviarJson } from '../lib/http.js';

export default function handler(req, res) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return enviarJson(res, 500, { erro: 'Configure SUPABASE_URL e SUPABASE_ANON_KEY nas variáveis de ambiente da Vercel.' });
  }
  const [lat, lng] = (process.env.MAPA_CENTRO || '-25.4284,-49.2733').split(',').map(Number);
  enviarJson(res, 200, {
    supabaseUrl,
    supabaseAnonKey,
    mapaCentro: { lat, lng },
    mapaZoom: Number(process.env.MAPA_ZOOM || 12),
    alertaAceiteSeg: Number(process.env.ALERTA_ACEITE_SEG || 120),
    criarUsuarioPelaGestao: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    // 'google' = número da casa preciso; 'osm' = gratuito (o número pode ser aproximado)
    buscaProvedor: ['google', 'mapbox'].includes(String(process.env.GEOCODER_PROVIDER || '').toLowerCase()) && process.env.GEOCODER_API_KEY
      ? String(process.env.GEOCODER_PROVIDER).toLowerCase() : 'osm',
  }, 300);
}

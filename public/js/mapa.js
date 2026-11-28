// Utilidades do Leaflet (mapa OpenStreetMap)
/* global L */
import { SITUACOES_VIATURA, PRIORIDADES } from './regras.js';
import { esc } from './supa.js';

export function criarMapa(elemento, centro, zoom = 12) {
  const mapa = L.map(elemento, { zoomControl: true }).setView([centro.lat, centro.lng], zoom);
  const ruas = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; colaboradores do OpenStreetMap',
  }).addTo(mapa);
  const satelite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagens &copy; Esri',
  });
  L.control.layers({ Ruas: ruas, 'Satélite': satelite }, null, { position: 'topright' }).addTo(mapa);
  return mapa;
}

export function iconeViatura(prefixo, situacao, destaque = false) {
  const cor = SITUACOES_VIATURA[situacao]?.cor || '#555';
  return L.divIcon({
    className: 'marcador-viatura-wrap',
    html: `<div class="marcador-viatura${destaque ? ' destaque' : ''}" style="background:${cor}">${esc(prefixo)}</div>`,
    iconSize: null,
    iconAnchor: [30, 14],
  });
}

export function iconeOcorrencia(prioridade, rotulo = '', selecionada = false) {
  const cor = PRIORIDADES[prioridade]?.cor || '#d32f2f';
  return L.divIcon({
    className: 'marcador-ocorrencia-wrap',
    html: `<div class="marcador-ocorrencia${selecionada ? ' selecionada' : ''}" style="--cor:${cor}"><span>${esc(rotulo)}</span></div>`,
    iconSize: [30, 42],
    iconAnchor: [15, 42],
  });
}

export function iconeLugar(letra, classe) {
  return L.divIcon({ className: '', html: `<div class="marcador-lugar ${classe}">${letra}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
}

export function iconeNovoPonto() {
  return L.divIcon({ className: '', html: '<div class="marcador-novo"></div>', iconSize: [34, 46], iconAnchor: [17, 46] });
}

export function iconeEu() {
  return L.divIcon({ className: '', html: '<div class="marcador-eu"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
}

/** Rota pelo servidor (OSRM). Devolve null se falhar (o mapa mostra linha reta). */
export async function buscarRota(de, para) {
  try {
    const r = await fetch(`/api/rota?de=${de.lat},${de.lng}&para=${para.lat},${para.lng}`);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

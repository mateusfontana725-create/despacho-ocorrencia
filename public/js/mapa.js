// Utilidades do Leaflet (mapa OpenStreetMap)
/* global L */
import { SITUACOES_VIATURA, PRIORIDADES } from './regras.js';
import { esc } from './supa.js';

export function criarMapa(elemento, centro, zoom = 12) {
  const mapa = L.map(elemento, { zoomControl: true }).setView([centro.lat, centro.lng], zoom);
  // Mapa padrão: ruas da Esri (limpo e com nomes); OpenStreetMap e satélite como opção
  const limpo = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Mapa &copy; Esri, HERE, Garmin, &copy; OpenStreetMap',
  }).addTo(mapa);
  const ruas = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; colaboradores do OpenStreetMap',
  });
  const satelite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagens &copy; Esri',
  });
  L.control.layers({ Mapa: limpo, 'Ruas detalhadas': ruas, 'Satélite': satelite }, null, { position: 'topright' }).addTo(mapa);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(mapa);
  adicionarControles(mapa, centro, zoom);
  return mapa;
}

// Botões: voltar ao centro do COBOM, ir para a minha posição, tela cheia
function adicionarControles(mapa, centro, zoom) {
  const Controle = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const div = L.DomUtil.create('div', 'leaflet-bar controle-mapa');
      div.innerHTML = `<button type="button" title="Voltar à área do COBOM" data-c="centro">🏠</button>
        <button type="button" title="Minha posição" data-c="eu">📍</button>
        <button type="button" title="Tela cheia" data-c="cheia">⛶</button>`;
      L.DomEvent.disableClickPropagation(div);
      div.addEventListener('click', (ev) => {
        const b = ev.target.closest('button');
        if (!b) return;
        if (b.dataset.c === 'centro') mapa.flyTo([centro.lat, centro.lng], zoom);
        if (b.dataset.c === 'eu') {
          navigator.geolocation?.getCurrentPosition(
            (p) => mapa.flyTo([p.coords.latitude, p.coords.longitude], 16),
            () => alert('Não foi possível obter sua posição (permita a localização no navegador).'),
            { enableHighAccuracy: true, timeout: 8000 },
          );
        }
        if (b.dataset.c === 'cheia') {
          const el = mapa.getContainer();
          if (document.fullscreenElement) document.exitFullscreen();
          else el.requestFullscreen?.().catch(() => {});
        }
      });
      return div;
    },
  });
  new Controle().addTo(mapa);
  // Mantém o mapa do tamanho certo quando a tela/painel muda de tamanho
  if ('ResizeObserver' in window) {
    const obs = new ResizeObserver(() => { try { if (mapa._loaded && mapa._mapPane) mapa.invalidateSize(); } catch { /* mapa removido */ } });
    obs.observe(mapa.getContainer());
    mapa.on('unload', () => obs.disconnect());
  }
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

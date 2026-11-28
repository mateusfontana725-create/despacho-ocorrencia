// Regras do despacho — módulo puro (sem DOM), usado pelas telas e pelos testes.
// A máquina de situações espelha a função public.proxima_situacao do banco.

export const PRIORIDADES = {
  vermelho: { rotulo: 'Vermelha', ordem: 1, cor: '#d32f2f' },
  amarelo: { rotulo: 'Amarela', ordem: 2, cor: '#f9a825' },
  verde: { rotulo: 'Verde', ordem: 3, cor: '#2e7d32' },
};

export const SITUACOES_OCORRENCIA = {
  aberta: { rotulo: 'Aguardando despacho', cor: '#d32f2f' },
  despachada: { rotulo: 'Despachada (aguardando aceite)', cor: '#ef6c00' },
  a_caminho: { rotulo: 'A caminho', cor: '#1565c0' },
  no_local: { rotulo: 'No local', cor: '#6a1b9a' },
  transportando: { rotulo: 'Transportando', cor: '#00838f' },
  no_hospital: { rotulo: 'No hospital', cor: '#4e342e' },
  encerrada: { rotulo: 'Encerrada', cor: '#616161' },
  cancelada: { rotulo: 'Cancelada', cor: '#9e9e9e' },
};

export const SITUACOES_VIATURA = {
  fora_de_servico: { rotulo: 'Fora de serviço', cor: '#9e9e9e' },
  disponivel: { rotulo: 'Disponível', cor: '#2e7d32' },
  empenhada: { rotulo: 'Empenhada', cor: '#ef6c00' },
  no_local: { rotulo: 'No local', cor: '#6a1b9a' },
  transportando: { rotulo: 'Transportando', cor: '#00838f' },
  no_hospital: { rotulo: 'No hospital', cor: '#4e342e' },
  indisponivel: { rotulo: 'Indisponível', cor: '#c62828' },
};

export const DESFECHOS = {
  encaminhado_hospital: { rotulo: 'Encaminhado ao hospital', exigeHospital: true },
  atendido_no_local: { rotulo: 'Atendido no local', exigeHospital: false },
  recusou_atendimento: { rotulo: 'Recusou atendimento', exigeHospital: false },
  obito: { rotulo: 'Óbito', exigeHospital: false },
  sem_vitima_no_local: { rotulo: 'Sem vítima no local', exigeHospital: false },
  trote: { rotulo: 'Trote', exigeHospital: false },
  cancelado: { rotulo: 'Cancelado', exigeHospital: false },
};

export const TIPOS_VIATURA = {
  USA: 'USA — Unidade de Suporte Avançado',
  USB: 'USB — Unidade de Suporte Básico',
  ABTR: 'ABTR — Auto Bomba Tanque Resgate',
  UR: 'UR — Unidade de Resgate',
  VTR: 'VTR — Viatura',
  OUTRO: 'Outro',
};

export const PAPEIS = {
  atendente: 'Atendente (COBOM)',
  despachante: 'Despachante (COBOM)',
  guarnicao: 'Guarnição',
  gestor: 'Gestor',
};

export const MOTIVOS_RECUSA = [
  'Viatura em outra ocorrência',
  'Problema mecânico',
  'Fora da área de atuação',
  'Equipe incompleta',
  'Abastecimento / limpeza',
  'Outro',
];

export const MOTIVOS_CANCELAMENTO = [
  'Solicitante cancelou',
  'Vítima removida por terceiros',
  'Vítima já atendida por outra equipe',
  'Ocorrência duplicada',
  'Trote',
  'Endereço não localizado',
  'Outro',
];

export const MOTIVOS_INDISPONIVEL = ['Manutenção', 'Abastecimento', 'Limpeza / desinfecção', 'Reposição de material', 'Outro'];

export const TIPOS_EVENTO = {
  criada: 'Ocorrência criada',
  despachada: 'Despachada',
  aceita: 'Aceita pela guarnição',
  recusada: 'Recusada pela guarnição',
  no_local: 'Chegou no local',
  saiu_do_local: 'Saiu do local (transportando)',
  no_hospital: 'Chegou no hospital',
  liberada: 'Liberada do hospital',
  encerrada: 'Encerrada',
  cancelada: 'Cancelada',
  turno_aberto: 'Turno aberto',
  turno_encerrado: 'Turno encerrado',
  viatura_disponivel: 'Viatura disponível',
  viatura_indisponivel: 'Viatura indisponível',
};

const DESFECHOS_QUE_ENCERRAM = Object.keys(DESFECHOS).filter((d) => !DESFECHOS[d].exigeHospital);
const EM_ANDAMENTO = ['aberta', 'despachada', 'a_caminho', 'no_local', 'transportando', 'no_hospital'];

/** Nova situação da ocorrência após um evento, ou null se a passagem não é permitida. */
export function proximaSituacao(situacao, evento, desfecho = null) {
  switch (evento) {
    case 'despachada': return situacao === 'aberta' ? 'despachada' : null;
    case 'aceita': return situacao === 'despachada' ? 'a_caminho' : null;
    case 'recusada': return situacao === 'despachada' ? 'aberta' : null;
    case 'no_local': return situacao === 'a_caminho' ? 'no_local' : null;
    case 'desfecho':
      if (situacao !== 'no_local') return null;
      if (desfecho === 'encaminhado_hospital') return 'transportando';
      return DESFECHOS_QUE_ENCERRAM.includes(desfecho) ? 'encerrada' : null;
    case 'no_hospital': return situacao === 'transportando' ? 'no_hospital' : null;
    case 'liberada': return situacao === 'no_hospital' ? 'encerrada' : null;
    case 'cancelada': return EM_ANDAMENTO.includes(situacao) ? 'cancelada' : null;
    default: return null;
  }
}

/** Situação da viatura que acompanha a situação da ocorrência. */
export function situacaoViaturaPara(situacaoOcorrencia) {
  return {
    despachada: 'empenhada', a_caminho: 'empenhada', no_local: 'no_local',
    transportando: 'transportando', no_hospital: 'no_hospital',
  }[situacaoOcorrencia] || 'disponivel';
}

/** Qual é o próximo botão da guarnição para a situação atual da ocorrência. */
export function proximaAcaoGuarnicao(situacao) {
  return {
    despachada: 'responder', a_caminho: 'no_local', no_local: 'desfecho',
    transportando: 'no_hospital', no_hospital: 'liberada',
  }[situacao] || null;
}

export function emAndamento(situacao) {
  return EM_ANDAMENTO.includes(situacao);
}

/** Distância em km (fórmula de Haversine). */
export function distanciaKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null || a.lng == null || b.lng == null) return null;
  const R = 6371;
  const rad = (g) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatarDistancia(km) {
  if (km == null) return '—';
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1).replace('.', ',')} km`;
}

/** 75 -> "1min 15s"; 3725 -> "1h 02min" */
export function formatarDuracao(segundos) {
  if (segundos == null || Number.isNaN(Number(segundos))) return '—';
  const s = Math.max(0, Math.round(Number(segundos)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}min`;
  if (m > 0) return `${m}min ${String(r).padStart(2, '0')}s`;
  return `${r}s`;
}

/** Fila: prioridade (vermelha primeiro) e, dentro dela, quem espera há mais tempo. */
export function ordenarFila(ocorrencias) {
  return [...ocorrencias].sort((a, b) => {
    const pa = PRIORIDADES[a.prioridade]?.ordem ?? 9;
    const pb = PRIORIDADES[b.prioridade]?.ordem ?? 9;
    if (pa !== pb) return pa - pb;
    return new Date(a.criada_em) - new Date(b.criada_em);
  });
}

/** Viaturas disponíveis ordenadas pela distância até o ponto (posição do último toque ou base). */
export function sugerirViaturas(viaturas, ponto, bases = []) {
  const basePorId = Object.fromEntries(bases.map((b) => [b.id, b]));
  return viaturas
    .filter((v) => v.ativa !== false && v.situacao === 'disponivel')
    .map((v) => {
      const base = basePorId[v.base_id];
      const origem = v.ultima_lat != null
        ? { lat: v.ultima_lat, lng: v.ultima_lng, fonte: 'ultimo_toque' }
        : base && base.lat != null ? { lat: base.lat, lng: base.lng, fonte: 'base' } : null;
      return { ...v, origem, distancia_km: distanciaKm(origem, ponto) };
    })
    .sort((a, b) => (a.distancia_km ?? Infinity) - (b.distancia_km ?? Infinity));
}

/** Percentil (p de 0 a 100) por interpolação linear; ignora nulos. */
export function percentil(valores, p) {
  const v = valores.filter((x) => x != null && !Number.isNaN(Number(x))).map(Number).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = ((v.length - 1) * p) / 100;
  const base = Math.floor(pos);
  const resto = pos - base;
  return v[base + 1] !== undefined ? v[base] + resto * (v[base + 1] - v[base]) : v[base];
}

export function media(valores) {
  const v = valores.filter((x) => x != null && !Number.isNaN(Number(x))).map(Number);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** Identificador único de cada toque (trava contra reenvio em dobro). */
export function novoClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

export function linkGoogleMaps(lat, lng) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
}

export function linkWaze(lat, lng) {
  return `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
}

// Central de Despacho do COBOM.
// Fluxo principal: buscar o endereço → conferir o ponto no mapa → escolher a viatura → despachar.
// O despacho vai para a VIATURA: todos os aparelhos da guarnição que entraram no turno dela recebem o chamado.
/* global L */
import {
  exigirLogin, rpc, sair, $, $$, esc, aviso, avisoErro, hora, dataHora, segundosDesde, dialogo, bipe, liberarSom,
} from './supa.js';
import {
  PRIORIDADES, SITUACOES_OCORRENCIA, SITUACOES_VIATURA, DESFECHOS, TIPOS_EVENTO, TIPOS_VIATURA, MOTIVOS_RECUSA,
  MOTIVOS_INDISPONIVEL, MOTIVOS_CANCELAMENTO, ordenarFila, sugerirViaturas, distanciaKm, formatarDuracao, formatarDistancia,
  proximaAcaoGuarnicao, emAndamento, novoClientId,
} from './regras.js';
import { criarMapa, iconeOcorrencia, iconeLugar, iconeNovoPonto, buscarRota } from './mapa.js';
import { criarGestao } from './gestao-modulos.js';

const { sb, perfil, config } = await exigirLogin(['atendente', 'despachante', 'gestor']);
const LIMITE_ACEITE = config.alertaAceiteSeg || 120;
const ehGestor = perfil.papel === 'gestor';

// ===================================================================== estado
const E = {
  naturezas: [], bases: [], hospitais: [], viaturas: [], turnos: [], ocorrencias: [], despachos: [], eventos: [],
  lista: 'ocorrencias', filtroVt: null, verEncerradas: false,
  ctx: null,              // { tipo: 'novo' } | { tipo: 'oc', id } | { tipo: 'vt', id } | { tipo: 'cadastro' }
  ponto: null,            // local do novo atendimento { lat, lng, endereco, precisao, perto, editado }
  escolha: undefined,     // viatura escolhida: id | '' (sem viatura) | undefined (a mais rápida)
  inicioAtendimento: null, clientIdForm: null,
  etas: {}, rotas: {}, alertados: {}, anteriores: null, marcando: false, sessaoBusca: null,
};

// ===================================================================== utilidades
const porId = (lista) => Object.fromEntries(lista.map((x) => [x.id, x]));
const despachoDe = (ocId) => E.despachos.find((d) => d.ocorrencia_id === ocId);
const despachoDaViatura = (vtId) => E.despachos.find((d) => d.viatura_id === vtId);
const turnoDe = (vtId) => E.turnos.find((t) => t.viatura_id === vtId);
const corVt = (s) => SITUACOES_VIATURA[s]?.cor || '#6b7280';
const ehCelular = () => window.matchMedia('(max-width: 760px)').matches;
const EM_ATENDIMENTO = ['empenhada', 'no_local', 'transportando', 'no_hospital'];
const ICONE_TIPO = { USA: '🚑', USB: '🚑', UR: '🚑', ABTR: '🚒', VTR: '🚓', OUTRO: '🚐' };

function tituloOc(o) {
  if (o.naturezas?.nome) return o.naturezas.nome;
  if (o.descricao) return o.descricao.length > 64 ? o.descricao.slice(0, 62) + '…' : o.descricao;
  return 'Ocorrência';
}
const partesEndereco = (e) => {
  const [p, ...resto] = String(e || '').split(' — ');
  return { p, s: resto.join(' — ') };
};
const chip = (rotulo, cor) => `<span class="chip" style="--c:${cor}">${esc(rotulo)}</span>`;
const chipSitOc = (s) => { const i = SITUACOES_OCORRENCIA[s] || { rotulo: s, cor: '#6b7280' }; return chip(i.rotulo, i.cor); };
const chipSitVt = (s) => { const i = SITUACOES_VIATURA[s] || { rotulo: s, cor: '#6b7280' }; return chip(i.rotulo, i.cor); };

function posicaoViatura(v) {
  if (!v) return null;
  if (v.ultima_lat != null) return { lat: v.ultima_lat, lng: v.ultima_lng, fonte: 'toque' };
  const b = porId(E.bases)[v.base_id];
  return b && b.lat != null ? { lat: b.lat, lng: b.lng, fonte: 'base' } : null;
}

// Guarnição vinculada à viatura: equipe do turno + quantos aparelhos estão no app
function guarnicao(v) {
  const t = turnoDe(v.id);
  const equipe = t ? (t.equipe || []).filter((p) => p.nome) : [];
  const aparelhos = t ? (t.usuarios || []).length : 0;
  let resumo;
  if (v.situacao === 'fora_de_servico') resumo = 'Fora de serviço';
  else if (!aparelhos) resumo = '⚠ Guarnição fora do app — avise por rádio';
  else resumo = `${equipe.length ? equipe.map((p) => p.nome).join(', ') : 'Guarnição no app'} · 📱 ${aparelhos}`;
  return { t, equipe, aparelhos, resumo, semApp: v.situacao !== 'fora_de_servico' && !aparelhos };
}

// ===================================================================== cabeçalho e conta
const PAPEL_ROTULO = { atendente: 'Atendente', despachante: 'Despachante', gestor: 'Gestor', guarnicao: 'Guarnição' };
$('#nome-usuario').textContent = perfil.nome || perfil.email || 'Usuário';
$('#papel-usuario').textContent = `${PAPEL_ROTULO[perfil.papel] || perfil.papel}${perfil.unidade ? ' · ' + perfil.unidade : ''}`;
$('#iniciais').textContent = (perfil.nome || perfil.email || '?').split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
$('#btn-sair').onclick = sair;
const menuConta = $('#menu-conta');
$('#btn-conta').onclick = (ev) => {
  ev.stopPropagation();
  const abrir = menuConta.classList.contains('oculto');
  menuConta.classList.toggle('oculto', !abrir);
  $('#btn-conta').setAttribute('aria-expanded', String(abrir));
};
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('.cd-conta')) { menuConta.classList.add('oculto'); $('#btn-conta').setAttribute('aria-expanded', 'false'); }
});
$('#marca').onclick = (ev) => { ev.preventDefault(); fecharModulo(); };
document.addEventListener('pointerdown', liberarSom, { once: true });
$('#ind-abertas').onclick = () => mostrarLista('ocorrencias');
$('#ind-andamento').onclick = () => mostrarLista('ocorrencias');
$('#ind-livres').onclick = () => { E.filtroVt = 'disponivel'; mostrarLista('viaturas'); };

// ===================================================================== mapa
const mapa = criarMapa('mapa', config.mapaCentro, config.mapaZoom);
const camLugares = L.layerGroup().addTo(mapa);
const camRota = L.layerGroup().addTo(mapa);
const camViaturas = L.layerGroup().addTo(mapa);
const camOcorrencias = L.layerGroup().addTo(mapa);
let marcadorNovo = null;

mapa.on('contextmenu', (ev) => marcarPonto(ev.latlng.lat, ev.latlng.lng));
mapa.on('click', (ev) => { if (E.marcando) { pararMarcacao(); marcarPonto(ev.latlng.lat, ev.latlng.lng); } });

function iconeVt(v, selecionada) {
  return L.divIcon({
    className: '',
    html: `<div class="cd-mk-vt ${selecionada ? 'sel' : ''}" style="background:${corVt(v.situacao)}">${ICONE_TIPO[v.tipo] || '🚑'} ${esc(v.prefixo)}</div>`,
    iconSize: null, iconAnchor: [34, 14],
  });
}

// Área do mapa que os painéis não cobrem
function areaVisivel() {
  const tam = mapa.getSize();
  let x0 = 0; let x1 = tam.x; let y1 = tam.y;
  const lista = $('#painel-lista');
  if (!ehCelular() && lista.offsetParent) x0 = lista.offsetLeft + lista.offsetWidth;
  if (!painel.classList.contains('oculto')) {
    if (ehCelular()) y1 = tam.y - painel.offsetHeight;
    else if (painel.offsetLeft > x0) x1 = painel.offsetLeft;
  }
  return { x0, x1, y0: 0, y1, tam };
}
function centralizar(lat, lng, zoom) {
  mapa.invalidateSize();
  const z = zoom ?? mapa.getZoom();
  const a = areaVisivel();
  const off = L.point(a.tam.x / 2 - (a.x0 + a.x1) / 2, a.tam.y / 2 - (a.y0 + a.y1) / 2);
  mapa.setView(mapa.unproject(mapa.project([lat, lng], z).add(off), z), z, { animate: true });
}
function enquadrar(pontos) {
  if (!pontos.length) return;
  mapa.invalidateSize();
  const a = areaVisivel();
  mapa.fitBounds(L.latLngBounds(pontos.map((p) => [p.lat, p.lng])), {
    paddingTopLeft: [a.x0 + 50, 60], paddingBottomRight: [a.tam.x - a.x1 + 50, a.tam.y - a.y1 + 50], maxZoom: 16,
  });
}

function desenharLugares() {
  camLugares.clearLayers();
  for (const h of E.hospitais) if (h.lat != null) L.marker([h.lat, h.lng], { icon: iconeLugar('H', 'hospital') }).bindTooltip(h.nome).addTo(camLugares);
  for (const b of E.bases) if (b.lat != null) L.marker([b.lat, b.lng], { icon: iconeLugar('B', 'base') }).bindTooltip(b.nome).addTo(camLugares);
}

function renderMapa() {
  camViaturas.clearLayers();
  camOcorrencias.clearLayers();
  const vtSel = viaturaEmFoco();
  for (const v of E.viaturas) {
    if (v.situacao === 'fora_de_servico' && vtSel !== v.id) continue;
    const p = posicaoViatura(v);
    if (!p) continue;
    L.marker([p.lat, p.lng], { icon: iconeVt(v, vtSel === v.id), zIndexOffset: vtSel === v.id ? 1500 : 500 })
      .bindTooltip(`${v.prefixo} · ${SITUACOES_VIATURA[v.situacao]?.rotulo}${p.fonte === 'base' ? ' (na base)' : ` (último toque ${hora(v.ultima_posicao_em).slice(0, 5)})`}`)
      .on('click', () => abrirViatura(v.id))
      .addTo(camViaturas);
  }
  const ocSel = E.ctx?.tipo === 'oc' ? E.ctx.id : null;
  for (const o of E.ocorrencias) {
    if (!emAndamento(o.situacao) && o.id !== ocSel) continue;
    L.marker([o.lat, o.lng], { icon: iconeOcorrencia(o.prioridade, o.numero.slice(-3), o.id === ocSel), zIndexOffset: 1000 })
      .bindTooltip(`${o.numero} · ${esc(tituloOc(o))}<br>${esc(partesEndereco(o.endereco).p)}`)
      .on('click', () => abrirOcorrencia(o.id))
      .addTo(camOcorrencias);
  }
  desenharRota();
}

function pontoDoContexto() {
  if (E.ctx?.tipo === 'novo') return E.ponto;
  if (E.ctx?.tipo === 'oc') { const o = porId(E.ocorrencias)[E.ctx.id]; return o ? { lat: o.lat, lng: o.lng } : null; }
  return null;
}
// Viatura em destaque: a escolhida no formulário, a da ocorrência aberta ou a aberta no painel
function viaturaEmFoco() {
  if (!E.ctx) return null;
  if (E.ctx.tipo === 'vt') return E.ctx.id;
  if (E.ctx.tipo === 'oc') { const d = despachoDe(E.ctx.id); if (d) return d.viatura_id; }
  if (E.ctx.tipo === 'oc' || E.ctx.tipo === 'novo') return escolhaAtual(pontoDoContexto())?.id || null;
  return null;
}

// Rota no mapa: da viatura até o local (ou do local até o hospital, no transporte)
let rotaDesenhada = '';
async function desenharRota() {
  let de = null; let para = null; let cor = '#1d4ed8';
  if (E.ctx?.tipo === 'novo' && E.ponto) {
    de = posicaoViatura(porId(E.viaturas)[viaturaEmFoco()]); para = E.ponto;
  } else if (E.ctx?.tipo === 'oc') {
    const o = porId(E.ocorrencias)[E.ctx.id];
    if (o && emAndamento(o.situacao)) {
      if (['transportando', 'no_hospital'].includes(o.situacao)) {
        const h = porId(E.hospitais)[o.hospital_id];
        if (h && h.lat != null) { de = o; para = h; cor = '#0e7490'; }
      } else if (o.situacao !== 'no_local') {
        de = posicaoViatura(porId(E.viaturas)[viaturaEmFoco()]); para = o;
      }
    }
  }
  const chave = de && para ? `${de.lat},${de.lng}|${para.lat},${para.lng}` : '';
  if (chave === rotaDesenhada) return;
  rotaDesenhada = chave;
  camRota.clearLayers();
  if (!chave) return;
  L.polyline([[de.lat, de.lng], [para.lat, para.lng]], { color: cor, weight: 3, dashArray: '6 8', opacity: 0.6 }).addTo(camRota);
  const r = E.rotas[chave] || await buscarRota(de, para);
  if (r) E.rotas[chave] = r;
  if (rotaDesenhada !== chave) return;
  camRota.clearLayers();
  if (r) {
    L.polyline(r.coordenadas, { color: '#fff', weight: 9, opacity: 0.9 }).addTo(camRota);
    L.polyline(r.coordenadas, { color: cor, weight: 5, opacity: 0.95 }).addTo(camRota);
    const meio = r.coordenadas[Math.floor(r.coordenadas.length / 2)];
    if (r.distancia_m > 40) L.tooltip({ permanent: true, direction: 'center', className: 'cd-rota-rotulo' })
      .setLatLng(meio).setContent(`${formatarDuracao(r.duracao_s)} · ${formatarDistancia(r.distancia_m / 1000)}`).addTo(camRota);
  } else {
    L.polyline([[de.lat, de.lng], [para.lat, para.lng]], { color: cor, weight: 3, dashArray: '6 8' }).addTo(camRota);
  }
}

// ===================================================================== dados
async function carregarCadastros() {
  const [n, b, h] = await Promise.all([
    sb.from('naturezas').select('*').eq('ativa', true).order('nome'),
    sb.from('bases').select('*').eq('ativa', true).order('nome'),
    sb.from('hospitais').select('*').eq('ativo', true).order('nome'),
  ]);
  for (const r of [n, b, h]) if (r.error) throw r.error;
  E.naturezas = n.data; E.bases = b.data; E.hospitais = h.data;
  desenharLugares();
}

async function recarregar() {
  const desde = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
  const [o, d, v, t] = await Promise.all([
    sb.from('ocorrencias').select('*, naturezas(nome), hospitais(nome)')
      .or(`situacao.in.(aberta,despachada,a_caminho,no_local,transportando,no_hospital),encerrada_em.gte.${desde}`)
      .order('criada_em', { ascending: false }).limit(500),
    sb.from('despachos').select('*').is('encerrado_em', null),
    sb.from('viaturas').select('*').eq('ativa', true).order('prefixo'),
    sb.from('turnos').select('*').is('fim', null),
  ]);
  for (const r of [o, d, v, t]) if (r.error) throw r.error;
  E.ocorrencias = o.data; E.despachos = d.data; E.viaturas = v.data; E.turnos = t.data;
  detectarMudancas();
  if (E.ctx?.tipo === 'oc') await carregarEventos();
  renderTudo();
}

async function carregarEventos() {
  if (E.ctx?.tipo !== 'oc') return;
  const r = await sb.from('eventos_ocorrencia').select('*').eq('ocorrencia_id', E.ctx.id).order('em');
  if (!r.error) E.eventos = r.data;
}

// Recusa e aceite (QAP) avisados na hora
function detectarMudancas() {
  const atuais = porId(E.despachos);
  if (E.anteriores) {
    const ocs = porId(E.ocorrencias);
    const vts = porId(E.viaturas);
    for (const d of Object.values(E.anteriores)) {
      if (!atuais[d.id] && ocs[d.ocorrencia_id]?.situacao === 'aberta') {
        aviso(`${vts[d.viatura_id]?.prefixo || 'Viatura'} RECUSOU ${ocs[d.ocorrencia_id].numero}. Escolha outra viatura.`, 'alerta', 10000);
        bipe({ vezes: 2, freq: 600 });
      }
    }
    for (const d of E.despachos) {
      const antes = E.anteriores[d.id];
      if (!antes || antes.aceito_em || !d.aceito_em) continue;
      const vt = vts[d.viatura_id];
      const oc = ocs[d.ocorrencia_id];
      const gps = vt && vt.ultima_lat != null && vt.ultima_posicao_em && Math.abs(new Date(vt.ultima_posicao_em) - new Date(d.aceito_em)) < 120000;
      const dist = gps && oc ? formatarDistancia(distanciaKm({ lat: vt.ultima_lat, lng: vt.ultima_lng }, oc)) : null;
      aviso(`✅ ${vt?.prefixo || 'Viatura'} ACEITOU ${oc?.numero || ''} (QAP) às ${hora(d.aceito_em).slice(0, 5)}${dist ? ` — a ${dist} do local` : ' — sem GPS no aceite'}.`, 'ok', 10000);
      bipe({ vezes: 1, freq: 1100 });
      if (gps && oc && E.ctx?.tipo === 'oc' && E.ctx.id === oc.id) setTimeout(() => enquadrar([{ lat: vt.ultima_lat, lng: vt.ultima_lng }, oc]), 100);
    }
  }
  E.anteriores = atuais;
}

let agendado = null;
function agendarRecarga() { clearTimeout(agendado); agendado = setTimeout(() => recarregar().catch(avisoErro), 250); }

const estadoRede = $('#estado-rede');
sb.channel('central')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'ocorrencias' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'despachos' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'viaturas' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos' }, agendarRecarga)
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'eventos_ocorrencia' }, agendarRecarga)
  .subscribe((status) => {
    const ok = status === 'SUBSCRIBED';
    estadoRede.textContent = ok ? 'ao vivo' : 'reconectando';
    estadoRede.classList.toggle('off', !ok);
    if (ok) agendarRecarga();
  });
setInterval(() => recarregar().catch(() => {}), 30000);

function renderTudo() {
  renderIndicadores();
  renderLista();
  renderMapa();
  renderContexto(true);
}

function renderIndicadores() {
  const ativas = E.ocorrencias.filter((o) => emAndamento(o.situacao));
  const abertas = ativas.filter((o) => o.situacao === 'aberta').length;
  const livres = E.viaturas.filter((v) => v.situacao === 'disponivel').length;
  const semAceite = E.despachos.some((d) => !d.aceito_em && segundosDesde(d.enviado_em) > LIMITE_ACEITE);
  $('#n-abertas').textContent = abertas;
  $('#n-andamento').textContent = ativas.length - abertas;
  $('#n-livres').textContent = livres;
  $('#b-oc').textContent = abertas || '';
  $('#ind-abertas').classList.toggle('alerta', abertas > 0);
  $('#ind-andamento').classList.toggle('alerta', semAceite);
  for (const [id, n, alerta] of [['c-oc', ativas.length, abertas > 0 || semAceite], ['c-oc-m', ativas.length, abertas > 0 || semAceite], ['c-vt', livres, false], ['c-vt-m', livres, false]]) {
    const el = $('#' + id); el.textContent = n; el.classList.toggle('alerta', alerta);
  }
  $('#legenda').innerHTML = Object.entries(SITUACOES_VIATURA).filter(([k]) => k !== 'fora_de_servico')
    .map(([, s]) => `<span><i style="--c:${s.cor}"></i>${esc(s.rotulo)}</span>`).join('') + '<span><i style="--c:#2563eb"></i>Hospital</span>';
}

// ===================================================================== lista (esquerda)
$$('.cd-segmento button').forEach((b) => { b.onclick = () => mostrarLista(b.dataset.lista, false); });
$('#btn-recolher').onclick = () => { document.body.classList.add('lista-recolhida'); $('#btn-abrir-lista').classList.remove('oculto'); };
$('#btn-abrir-lista').onclick = () => {
  // tablet: com o painel aberto a lista fica escondida; o botão fecha o painel e mostra a lista
  if (document.body.classList.contains('contexto-aberto') && window.matchMedia('(max-width: 1024px)').matches) fecharContexto();
  document.body.classList.remove('lista-recolhida');
  $('#btn-abrir-lista').classList.add('oculto');
};

function mostrarLista(qual, trocarNav = true) {
  E.lista = qual;
  document.body.classList.remove('lista-recolhida');
  $('#btn-abrir-lista').classList.add('oculto');
  $$('.cd-segmento button').forEach((b) => b.classList.toggle('ativo', b.dataset.lista === qual));
  if (typeof marcarTrilho === 'function' && !moduloAtual) marcarTrilho(qual);
  if (trocarNav && ehCelular()) definirNav(qual);
  renderLista();
}

function linhaOcorrencia(o) {
  const d = despachoDe(o.id);
  const vt = d && porId(E.viaturas)[d.viatura_id];
  const pendente = d && !d.aceito_em;
  const alerta = (pendente && segundosDesde(d.enviado_em) > LIMITE_ACEITE) || (o.situacao === 'aberta' && o.prioridade === 'vermelho');
  const desde = pendente ? d.enviado_em : o.criada_em;
  const aberta = emAndamento(o.situacao);
  const sel = E.ctx?.tipo === 'oc' && E.ctx.id === o.id;
  return `<button class="cd-oc ${sel ? 'sel' : ''} ${alerta ? 'alerta' : ''} ${aberta ? '' : 'fechada'}" data-oc="${o.id}" style="--cp:${PRIORIDADES[o.prioridade]?.cor}">
    <div style="min-width:0"><div class="num">${esc(o.numero)}</div><div class="t">${esc(tituloOc(o))}</div><div class="e">${esc(partesEndereco(o.endereco).p)}</div></div>
    <div class="r">${aberta
      ? `<div class="tempo" data-desde="${desde}">${formatarDuracao(segundosDesde(desde))}</div><div class="tempo-r">${pendente ? 'sem aceite' : o.situacao === 'aberta' ? 'esperando' : 'em curso'}</div>`
      : `<div class="tempo-r">${hora(o.encerrada_em).slice(0, 5)}</div>`}</div>
    <div class="c">${chipSitOc(o.situacao)}${vt ? `<span class="chip chip-viatura">${ICONE_TIPO[vt.tipo] || '🚑'} ${esc(vt.prefixo)}</span>` : ''}${o.situacao === 'cancelada' && o.motivo_cancelamento ? `<span class="chip" style="--c:#6b7280">${esc(o.motivo_cancelamento.slice(0, 28))}</span>` : ''}</div>
  </button>`;
}

const GRUPOS_VT = [
  { chave: 'disponivel', rotulo: 'Disponíveis', cor: SITUACOES_VIATURA.disponivel.cor, f: (v) => v.situacao === 'disponivel' },
  { chave: 'atendimento', rotulo: 'Em atendimento', cor: SITUACOES_VIATURA.empenhada.cor, f: (v) => EM_ATENDIMENTO.includes(v.situacao) },
  { chave: 'indisponivel', rotulo: 'Indisponíveis', cor: SITUACOES_VIATURA.indisponivel.cor, f: (v) => v.situacao === 'indisponivel' },
  { chave: 'fora', rotulo: 'Fora de serviço', cor: SITUACOES_VIATURA.fora_de_servico.cor, f: (v) => v.situacao === 'fora_de_servico' },
];

function linhaViatura(v) {
  const g = guarnicao(v);
  const d = despachoDaViatura(v.id);
  const oc = d && porId(E.ocorrencias)[d.ocorrencia_id];
  const sel = E.ctx?.tipo === 'vt' && E.ctx.id === v.id;
  return `<button class="cd-vt ${sel ? 'sel' : ''}" data-vt="${v.id}">
    <span class="cd-placa" style="--c:${corVt(v.situacao)}">${esc(v.prefixo)}</span>
    <span style="min-width:0"><span class="n">${esc(SITUACOES_VIATURA[v.situacao]?.rotulo)}${oc ? ` · ${esc(oc.numero.slice(-6))}` : ''}</span>
      <span class="g ${g.semApp ? 'alerta-txt' : ''}" style="display:block">${esc(v.motivo_indisponivel || g.resumo)}</span></span>
    <span class="suave" style="font-size:.74rem">${esc(v.tipo)}</span>
  </button>`;
}

function renderLista() {
  const caixa = $('#lista');
  let html = '';
  if (E.lista === 'ocorrencias') {
    const ativas = ordenarFila(E.ocorrencias.filter((o) => emAndamento(o.situacao)));
    const abertas = ativas.filter((o) => o.situacao === 'aberta');
    const curso = ativas.filter((o) => o.situacao !== 'aberta');
    if (!ativas.length) html += '<div class="cd-vazio"><b>Nenhuma ocorrência em andamento</b>Busque um endereço no topo para começar um atendimento.</div>';
    if (abertas.length) html += `<div class="cd-grupo">Aguardando despacho · ${abertas.length}</div>` + abertas.map(linhaOcorrencia).join('');
    if (curso.length) html += `<div class="cd-grupo">Em andamento · ${curso.length}</div>` + curso.map(linhaOcorrencia).join('');
    const fechadas = E.ocorrencias.filter((o) => !emAndamento(o.situacao)).sort((a, b) => new Date(b.encerrada_em) - new Date(a.encerrada_em));
    html += `<div class="cd-grupo">Encerradas (12 h) · ${fechadas.length}<button data-ver-encerradas>${E.verEncerradas ? 'ocultar' : 'mostrar'}</button></div>`;
    if (E.verEncerradas) html += fechadas.map(linhaOcorrencia).join('') || '<div class="cd-vazio">Nenhuma.</div>';
  } else {
    const vts = [...E.viaturas].sort((a, b) => a.prefixo.localeCompare(b.prefixo));
    html += `<div class="cd-resumo">${GRUPOS_VT.map((g) => `<button data-filtro="${g.chave}" class="${E.filtroVt === g.chave ? 'ativo' : ''}" style="--c:${g.cor}"><b>${vts.filter(g.f).length}</b><span>${g.rotulo}</span></button>`).join('')}</div>`;
    if (ehGestor) html += '<div style="display:flex;gap:6px;margin:6px 0 2px"><button class="botao secundario pequeno" data-cadastrar>＋ Cadastrar viatura</button><button class="botao secundario pequeno" data-modulo="cadastro-viaturas">Cadastros</button></div>';
    if (!vts.length) html += `<div class="cd-vazio"><b>Nenhuma viatura cadastrada</b>${ehGestor ? 'Use “Cadastrar viatura”.' : 'Peça ao gestor para cadastrar.'}</div>`;
    for (const g of GRUPOS_VT) {
      if (E.filtroVt && E.filtroVt !== g.chave) continue;
      const lista = vts.filter(g.f);
      if (lista.length) html += `<div class="cd-grupo">${g.rotulo} · ${lista.length}</div>` + lista.map(linhaViatura).join('');
    }
  }
  caixa.innerHTML = html;
  $$('[data-oc]', caixa).forEach((b) => { b.onclick = () => abrirOcorrencia(b.dataset.oc); });
  $$('[data-vt]', caixa).forEach((b) => { b.onclick = () => abrirViatura(b.dataset.vt); });
  $$('[data-filtro]', caixa).forEach((b) => { b.onclick = () => { E.filtroVt = E.filtroVt === b.dataset.filtro ? null : b.dataset.filtro; renderLista(); }; });
  const be = $('[data-ver-encerradas]', caixa);
  if (be) be.onclick = () => { E.verEncerradas = !E.verEncerradas; renderLista(); };
  const bc = $('[data-cadastrar]', caixa);
  if (bc) bc.onclick = abrirCadastroViatura;
  $$('[data-modulo]', caixa).forEach((b) => { b.onclick = () => abrirModulo(b.dataset.modulo); });
}

// ===================================================================== painel de contexto (direita)
const painel = $('#contexto');
const conteudo = $('#contexto-conteudo');
$('#contexto-alca').onclick = () => painel.classList.toggle('expandido');

function mostrarPainel() {
  painel.classList.remove('oculto');
  document.body.classList.add('contexto-aberto');
  if (ehCelular()) definirNav('mapa');
}

function fecharContexto() {
  E.ctx = null;
  E.escolha = undefined;
  removerPonto();
  painel.classList.add('oculto');
  painel.classList.remove('expandido');
  document.body.classList.remove('contexto-aberto');
  renderLista();
  renderMapa();
}

// No novo atendimento, uma atualização só redesenha as viaturas (não perde o que foi digitado)
function renderContexto(porAtualizacao = false) {
  if (!E.ctx) return;
  if (E.ctx.tipo === 'novo') {
    if (porAtualizacao) { desenharOpcoes(); atualizarBotaoPrincipal(); return; }
    renderNovo();
    return;
  }
  if (E.ctx.tipo === 'cadastro') { if (!porAtualizacao) renderCadastroViatura(); return; }
  const rolagem = $('.cd-corpo', conteudo)?.scrollTop || 0;
  const escolhaMarcada = $('#opcoes-vt input[name=vt]:checked', conteudo)?.value;
  if (escolhaMarcada !== undefined) E.escolha = escolhaMarcada;
  if (E.ctx.tipo === 'oc') renderOcorrencia();
  if (E.ctx.tipo === 'vt') renderViatura();
  const corpo = $('.cd-corpo', conteudo);
  if (corpo) corpo.scrollTop = rolagem;
}

function cabeca(sobre, titulo, chips = '') {
  return `<div class="cd-cabeca"><div class="tit"><div class="sobre">${sobre}</div><h2>${titulo}</h2>${chips ? `<div class="chips">${chips}</div>` : ''}</div>
    <button class="cd-fechar" data-fechar aria-label="Fechar">×</button></div>`;
}
function ligarFechar() { const b = $('[data-fechar]', conteudo); if (b) b.onclick = fecharContexto; }

// ---------------------------------------------------------------- escolha da viatura
function chaveEta(v, ponto) { const o = posicaoViatura(v); return o && ponto ? `${o.lat},${o.lng}|${ponto.lat},${ponto.lng}` : null; }

function opcoesOrdenadas(ponto) {
  const lista = sugerirViaturas(E.viaturas, ponto, E.bases).map((v) => ({ ...v, eta: E.etas[chaveEta(v, ponto)] }));
  return lista.sort((a, b) => (a.eta?.duracao_s ?? (a.distancia_km ?? 1e6) * 100) - (b.eta?.duracao_s ?? (b.distancia_km ?? 1e6) * 100));
}
function escolhaAtual(ponto) {
  if (E.escolha === '') return null;
  if (E.escolha) return porId(E.viaturas)[E.escolha] || null;
  return ponto ? opcoesOrdenadas(ponto)[0] || null : null;
}

async function calcularEtas(ponto) {
  if (!ponto) return;
  const perto = sugerirViaturas(E.viaturas, ponto, E.bases).filter((v) => v.origem).slice(0, 5);
  const faltam = perto.filter((v) => !E.etas[chaveEta(v, ponto)]);
  if (!faltam.length) return;
  await Promise.all(faltam.map(async (v) => {
    const k = chaveEta(v, ponto);
    const r = await buscarRota(v.origem, ponto);
    E.etas[k] = r ? { duracao_s: r.duracao_s, distancia_m: r.distancia_m } : { duracao_s: null, distancia_m: (v.distancia_km || 0) * 1000 };
    if (r) E.rotas[k] = r;
  }));
  const atual = pontoDoContexto();
  if (atual && atual.lat === ponto.lat && atual.lng === ponto.lng) { desenharOpcoes(); atualizarBotaoPrincipal(); renderMapa(); }
}

function htmlOpcoes(ponto) {
  const opcoes = opcoesOrdenadas(ponto);
  const marcada = E.escolha === '' ? '' : (E.escolha || opcoes[0]?.id || '');
  const fora = E.viaturas.filter((v) => v.situacao === 'fora_de_servico');
  const linha = (v, foraDeServico = false) => {
    const g = guarnicao(v);
    const eta = v.eta?.duracao_s != null ? `<b>${formatarDuracao(v.eta.duracao_s)}</b><span>${formatarDistancia(v.eta.distancia_m / 1000)}</span>`
      : v.distancia_km != null ? `<b>${formatarDistancia(v.distancia_km)}</b><span>${v.origem?.fonte === 'base' ? 'da base' : 'em linha reta'}</span>` : '<span>sem posição</span>';
    return `<label class="cd-opcao"><input type="radio" name="vt" value="${v.id}" ${marcada === v.id ? 'checked' : ''} ${foraDeServico ? 'data-fora="1"' : ''}>
      <span class="cd-placa" style="--c:${corVt(v.situacao)}">${esc(v.prefixo)}</span>
      <span style="min-width:0"><span class="n">${esc(v.tipo)} · ${esc(SITUACOES_VIATURA[v.situacao]?.rotulo)}</span>
        <span class="g ${g.semApp ? 'alerta-txt' : ''}" style="display:block">${esc(g.resumo)}</span></span>
      <span class="eta">${foraDeServico ? '<span>pôr em<br>serviço</span>' : eta}</span></label>`;
  };
  let html = '<div class="cd-opcoes">';
  html += opcoes.length ? opcoes.map((v) => linha(v)).join('') : `<div class="cd-alerta cinza" style="margin-top:0">Nenhuma viatura disponível agora.${fora.length ? ' Coloque uma em serviço abaixo.' : ''}</div>`;
  if (fora.length) {
    html += `<details class="cd-opcao-fora" ${opcoes.length ? '' : 'open'}><summary>Fora de serviço (${fora.length}) — pôr em serviço e despachar</summary>
      <div class="cd-opcoes">${fora.map((v) => linha(v, true)).join('')}</div></details>`;
  }
  html += `<label class="cd-opcao sem"><input type="radio" name="vt" value="" ${marcada === '' ? 'checked' : ''}>Registrar sem despachar agora</label>`;
  return html + '</div>';
}

function desenharOpcoes() {
  const caixa = $('#opcoes-vt', conteudo);
  if (!caixa) return;
  caixa.innerHTML = htmlOpcoes(pontoDoContexto());
  caixa.onchange = (ev) => {
    if (ev.target.name !== 'vt') return;
    E.escolha = ev.target.value;
    atualizarBotaoPrincipal();
    renderMapa();
  };
}

function viaturaMarcada() {
  const r = $('#opcoes-vt input[name=vt]:checked', conteudo);
  if (!r || !r.value) return null;
  return { v: porId(E.viaturas)[r.value], fora: Boolean(r.dataset.fora) };
}

function atualizarBotaoPrincipal() {
  const b = $('#btn-principal', conteudo);
  if (!b) return;
  const m = viaturaMarcada();
  const novo = E.ctx?.tipo === 'novo';
  if (!m) {
    b.textContent = novo ? 'Registrar ocorrência sem despacho' : 'Escolha uma viatura';
    b.disabled = !novo;
    b.className = 'cd-btn-principal azul';
  } else {
    b.disabled = false;
    b.className = 'cd-btn-principal';
    b.innerHTML = `${m.fora ? 'Pôr em serviço e despachar' : 'Despachar'} ${esc(m.v.prefixo)} <span aria-hidden="true">→</span>`;
  }
}

// ---------------------------------------------------------------- novo atendimento
function htmlPrecisao() {
  const p = E.ponto;
  if (!p) return '';
  if (p.precisao === 'exato') return '<div class="cd-precisao ok">✓ <span>Número encontrado. Confira a gota no mapa.</span></div>';
  if (p.precisao === 'link') return '<div class="cd-precisao ok">✓ <span>Local exato vindo do Google Maps.</span></div>';
  if (p.precisao === 'aprox') return '<div class="cd-precisao aprox">⚠ <span><b>Número aproximado</b>: a gota está na rua. Arraste até o imóvel ou cole na busca o link do Google Maps.</span></div>';
  return `<div class="cd-precisao manual">✋ <span>Ponto marcado à mão.${p.perto ? ` Perto de: ${esc(p.perto)}` : ''} Arraste a gota se precisar.</span></div>`;
}
const linkGoogle = (texto, p) => (texto
  ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(texto)}`
  : `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`);

function renderNovo() {
  const p = E.ponto;
  const end = partesEndereco(p.endereco);
  const naturezas = E.naturezas.map((n) => `<option value="${n.id}" data-p="${n.prioridade_padrao}">${esc(n.nome)}</option>`).join('');
  conteudo.innerHTML = `${cabeca('Novo atendimento', 'Confirme o local e despache')}
  <div class="cd-corpo"><form id="form-novo" autocomplete="off">
    <div class="cd-sec">
      <div class="cd-end"><div class="pino">📍</div><div style="min-width:0;flex:1">
        <div class="p" id="end-p">${esc(end.p || 'Local marcado no mapa')}</div>
        ${end.s ? `<div class="s">${esc(end.s)}</div>` : ''}
        <div class="coord" id="end-coord">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</div>
      </div></div>
      <div id="precisao">${htmlPrecisao()}</div>
      <div class="cd-end-acoes">
        <a class="botao secundario pequeno" id="btn-conferir" target="_blank" rel="noopener" href="${linkGoogle(end.p ? [end.p, end.s].filter(Boolean).join(', ') : '', p)}">Conferir no Google Maps ↗</a>
        <button type="button" class="botao secundario pequeno" id="btn-editar-end">Editar endereço</button>
      </div>
      <div class="cd-editar-end oculto" id="caixa-editar-end"><textarea name="endereco" rows="2">${esc(p.endereco || '')}</textarea></div>
    </div>
    <div class="cd-sec">
      <label class="cd-campo">O que aconteceu<textarea name="descricao" rows="2" required placeholder="Ex.: queda de moto, vítima consciente"></textarea></label>
      <label class="cd-campo">Natureza <small>(opcional)</small><select name="natureza"><option value="">—</option>${naturezas}</select></label>
      <div class="cd-campo" style="margin-bottom:4px">Prioridade
        <div class="cd-prio">${Object.entries(PRIORIDADES).map(([k, v]) => `<label class="${k}"><input type="radio" name="prioridade" value="${k}" ${k === 'amarelo' ? 'checked' : ''}><span>${v.rotulo}</span></label>`).join('')}</div>
      </div>
      <details class="cd-mais"><summary>＋ Solicitante, telefone, referência, vítimas</summary>
        <div class="cd-campo-linha"><label class="cd-campo">Telefone<input name="telefone" type="tel" inputmode="tel"></label><label class="cd-campo">Nome<input name="nome"></label></div>
        <div class="cd-campo-linha"><label class="cd-campo">Referência<input name="referencia"></label><label class="cd-campo" style="flex:0 0 90px">Vítimas<input name="vitimas" type="number" min="0" value="1"></label></div>
      </details>
    </div>
    <div class="cd-sec">
      <div class="cd-sec-t">Viatura <span style="text-transform:none;letter-spacing:0;font-weight:500">mais rápida primeiro</span></div>
      <div id="opcoes-vt"></div>
    </div>
  </form></div>
  <div class="cd-rodape"><button class="cd-btn-principal" id="btn-principal" form="form-novo" type="submit">Despachar</button></div>`;
  ligarFechar();
  const f = $('#form-novo');
  f.natureza.onchange = () => { const pr = f.natureza.selectedOptions[0]?.dataset.p; if (pr) f.querySelector(`[name=prioridade][value=${pr}]`).checked = true; };
  $('#btn-editar-end').onclick = () => { $('#caixa-editar-end').classList.toggle('oculto'); f.endereco.focus(); };
  f.endereco.addEventListener('input', () => {
    E.ponto.endereco = f.endereco.value; E.ponto.editado = true;
    $('#end-p').textContent = partesEndereco(f.endereco.value).p || 'Local marcado no mapa';
    $('#btn-conferir').href = linkGoogle(f.endereco.value.replace(/ — /g, ', '), E.ponto);
  });
  f.onsubmit = criarEDespachar;
  desenharOpcoes();
  atualizarBotaoPrincipal();
  calcularEtas(E.ponto);
  if (!ehCelular()) setTimeout(() => f.descricao.focus(), 60);
}

async function criarEDespachar(ev) {
  ev.preventDefault();
  const f = ev.target;
  const m = viaturaMarcada();
  const botao = $('#btn-principal', conteudo);
  if (!f.descricao.value.trim()) { f.descricao.focus(); aviso('Descreva rapidamente o que aconteceu.', 'alerta'); return; }
  if (m && !await dialogo({ titulo: `Despachar ${m.v.prefixo}?`, texto: `${partesEndereco(E.ponto.endereco).p || 'Local marcado'} — a guarnição da ${m.v.prefixo} recebe o chamado no app.`, confirmar: m.fora ? 'Pôr em serviço e despachar' : 'Despachar' })) return;
  botao.disabled = true;
  let criada = null;
  try {
    criada = await rpc('criar_ocorrencia', {
      p_endereco: (f.endereco.value || E.ponto.endereco || `Coordenada ${E.ponto.lat.toFixed(6)}, ${E.ponto.lng.toFixed(6)}`).trim(),
      p_lat: E.ponto.lat, p_lng: E.ponto.lng,
      p_natureza_id: f.natureza.value || null, p_prioridade: f.prioridade.value,
      p_n_vitimas: Number(f.vitimas.value || 1), p_descricao: f.descricao.value,
      p_solicitante_nome: f.nome.value, p_solicitante_telefone: f.telefone.value, p_referencia: f.referencia.value,
      p_atendimento_iniciado_em: E.inicioAtendimento, p_client_id: E.clientIdForm,
    });
    if (m) {
      if (m.fora) await rpc('colocar_em_servico', { p_viatura_id: m.v.id, p_client_id: novoClientId() });
      await rpc('despachar', { p_ocorrencia_id: criada.ocorrencia_id, p_viatura_id: m.v.id, p_client_id: novoClientId() });
      aviso(`${criada.numero} despachada para ${m.v.prefixo}. Aguardando aceite da guarnição.`, 'ok', 7000);
    } else {
      aviso(`${criada.numero} registrada. Despache quando houver viatura.`, 'ok');
    }
  } catch (e) {
    avisoErro(e);
    if (criada) aviso(`${criada.numero} foi criada, mas o despacho falhou. Despache pelo painel.`, 'alerta', 9000);
  }
  botao.disabled = false;
  if (criada) {
    $('#busca').value = '';
    removerPonto();
    E.escolha = undefined;
    E.inicioAtendimento = null;
    E.ctx = { tipo: 'oc', id: criada.ocorrencia_id };
    await recarregar();
    abrirOcorrencia(criada.ocorrencia_id);
  }
}

// ---------------------------------------------------------------- ocorrência
const ETAPAS = [
  ['aberta', 'Aberta'], ['despachada', 'Despachada'], ['a_caminho', 'A caminho'], ['no_local', 'No local'],
  ['transportando', 'Transporte'], ['no_hospital', 'Hospital'], ['encerrada', 'Encerrada'],
];
function htmlEtapas(o) {
  if (o.situacao === 'cancelada') return `<div class="cd-alerta cinza" style="margin:0">Cancelada${o.motivo_cancelamento ? ': ' + esc(o.motivo_cancelamento) : ''}</div>`;
  const comHospital = o.desfecho === 'encaminhado_hospital' || ['transportando', 'no_hospital'].includes(o.situacao);
  const etapas = ETAPAS.filter(([k]) => comHospital || !['transportando', 'no_hospital'].includes(k));
  const idx = etapas.findIndex(([k]) => k === o.situacao);
  return `<div class="cd-etapas">${etapas.map(([, r], i) => `<div class="cd-etapa ${i < idx || o.situacao === 'encerrada' ? 'feita' : i === idx ? 'atual' : ''}"><i></i>${r}</div>`).join('')}</div>`;
}

function htmlQap(o, v) {
  const ev = [...E.eventos].reverse().find((e) => e.tipo === 'aceita');
  if (!ev) return '';
  if (ev.lat == null) return `<div class="cd-alerta cinza">QAP às ${hora(ev.em).slice(0, 5)} — o aparelho não informou a posição.</div>`;
  const base = porId(E.bases)[v.base_id];
  const dBase = base && base.lat != null ? distanciaKm(ev, base) : null;
  return `<div class="cd-alerta verde">📍 QAP às ${hora(ev.em).slice(0, 5)}: a ${formatarDistancia(distanciaKm(ev, o))} do local${dBase != null ? ` · ${dBase < 0.3 ? 'estava na base' : 'a ' + formatarDistancia(dBase) + ' da base'}` : ''}</div>`;
}

function botoesRadio(acao) {
  return {
    responder: '<button type="button" class="botao secundario pequeno" data-radio="aceitar">Aceite</button><button type="button" class="botao secundario pequeno" data-radio="recusar">Recusa</button>',
    no_local: '<button type="button" class="botao secundario pequeno" data-radio="no_local">Chegou no local</button>',
    desfecho: '<button type="button" class="botao secundario pequeno" data-radio="desfecho">Desfecho</button>',
    no_hospital: '<button type="button" class="botao secundario pequeno" data-radio="no_hospital">Chegou no hospital</button>',
    liberada: '<button type="button" class="botao secundario pequeno" data-radio="liberada">Liberada</button>',
  }[acao] || '';
}

function renderOcorrencia() {
  const o = porId(E.ocorrencias)[E.ctx.id];
  if (!o) { fecharContexto(); return; }
  const d = despachoDe(o.id);
  const v = d && porId(E.viaturas)[d.viatura_id];
  const vts = porId(E.viaturas);
  const prio = PRIORIDADES[o.prioridade];
  const end = partesEndereco(o.endereco);
  const pendente = d && !d.aceito_em;
  const seg = pendente ? segundosDesde(d.enviado_em) : 0;
  const radio = botoesRadio(proximaAcaoGuarnicao(o.situacao));
  let html = cabeca(`${esc(o.numero)} · há <span data-desde="${o.criada_em}">${formatarDuracao(segundosDesde(o.criada_em))}</span>`, esc(tituloOc(o)),
    chipSitOc(o.situacao) + chip(`Prioridade ${prio?.rotulo}`, prio?.cor));
  html += '<div class="cd-corpo">';
  html += `<div class="cd-sec">${htmlEtapas(o)}</div>`;
  html += `<div class="cd-sec"><div class="cd-end"><div class="pino">📍</div><div style="min-width:0;flex:1"><div class="p">${esc(end.p)}</div>${end.s ? `<div class="s">${esc(end.s)}</div>` : ''}${o.referencia ? `<div class="s">Ref.: ${esc(o.referencia)}</div>` : ''}</div></div>
    <div class="cd-end-acoes"><button type="button" class="botao secundario pequeno" data-ver-local>Ver no mapa</button>
      <a class="botao secundario pequeno" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}">Google Maps ↗</a></div></div>`;
  if (o.situacao === 'aberta') {
    html += '<div class="cd-sec"><div class="cd-sec-t">Escolha a viatura <span style="text-transform:none;letter-spacing:0;font-weight:500">mais rápida primeiro</span></div><div id="opcoes-vt"></div></div>';
  }
  if (d && v) {
    const g = guarnicao(v);
    html += `<div class="cd-sec"><div class="cd-sec-t">Viatura empenhada <button type="button" class="botao secundario pequeno" data-abrir-vt="${v.id}">Detalhes</button></div>
      <div class="cd-vt-card"><span class="cd-placa" style="--c:${corVt(v.situacao)}">${esc(v.prefixo)}</span>
        <div><div style="font-weight:700">${esc(TIPOS_VIATURA[v.tipo] || v.tipo)}</div><div class="suave" style="font-size:.84rem">Despachada ${hora(d.enviado_em).slice(0, 5)}${d.aceito_em ? ` · aceita ${hora(d.aceito_em).slice(0, 5)}` : ''}</div></div></div>
      ${pendente ? `<div class="cd-alerta ${seg > LIMITE_ACEITE ? 'vermelho' : 'cinza'}">${seg > LIMITE_ACEITE ? '⚠ Sem aceite há' : 'Aguardando aceite há'} <span data-desde="${d.enviado_em}">${formatarDuracao(seg)}</span>${seg > LIMITE_ACEITE ? ' — contate por rádio.' : ''}</div>` : ''}
      ${g.semApp ? '<div class="cd-alerta vermelho">Ninguém da guarnição está no app: passe a ocorrência por rádio e registre abaixo.</div>' : ''}
      ${htmlQap(o, v)}
      ${g.equipe.length ? `<ul class="cd-guarnicao">${g.equipe.map((p) => `<li>${esc(p.nome)}<span>${esc(p.funcao || '')}</span></li>`).join('')}</ul>` : ''}
      ${radio ? `<details class="cd-radio"><summary>Registrar informação recebida por rádio</summary><div class="acoes">${radio}</div></details>` : ''}
    </div>`;
  }
  html += `<div class="cd-sec"><div class="cd-sec-t">Dados <a href="/ficha?id=${o.id}" target="_blank" rel="noopener">Ficha / PDF ↗</a></div><dl class="cd-info">
    ${o.naturezas?.nome && o.descricao ? `<dt>Relato</dt><dd>${esc(o.descricao)}</dd>` : ''}
    <dt>Solicitante</dt><dd>${esc(o.solicitante_nome || '—')}${o.solicitante_telefone ? ` · <a href="tel:${esc(o.solicitante_telefone)}">${esc(o.solicitante_telefone)}</a>` : ''}</dd>
    <dt>Vítimas</dt><dd>${o.n_vitimas}</dd>
    <dt>Criada</dt><dd>${dataHora(o.criada_em)}</dd>
    ${o.desfecho ? `<dt>Desfecho</dt><dd>${esc(DESFECHOS[o.desfecho]?.rotulo)}${o.hospitais?.nome ? ' → ' + esc(o.hospitais.nome) : ''}${o.observacao_desfecho ? `<br><small>${esc(o.observacao_desfecho)}</small>` : ''}</dd>` : ''}
  </dl></div>`;
  html += `<div class="cd-sec"><div class="cd-sec-t">Linha do tempo</div><ul class="linha-tempo">${E.eventos.map((ev) => `<li>
      <span class="quando">${hora(ev.em).slice(0, 5)}</span>${esc(TIPOS_EVENTO[ev.tipo] || ev.tipo)}${ev.viatura_id && vts[ev.viatura_id] ? ` · <b>${esc(vts[ev.viatura_id].prefixo)}</b>` : ''}
      ${ev.motivo ? `<br><small>${esc(ev.motivo)}</small>` : ''}${new Date(ev.recebido_em) - new Date(ev.em) > 60000 ? `<br><span class="atrasado">enviado sem internet — recebido ${hora(ev.recebido_em).slice(0, 5)}</span>` : ''}
    </li>`).join('') || '<li>Carregando…</li>'}</ul></div>`;
  html += '</div>';
  if (o.situacao === 'aberta') {
    html += `<div class="cd-rodape"><button class="cd-btn-principal" id="btn-principal" type="button">Despachar</button>
      <button type="button" class="botao perigo bloco" data-cancelar>Cancelar ocorrência</button></div>`;
  } else if (emAndamento(o.situacao)) {
    html += '<div class="cd-rodape"><button type="button" class="botao perigo bloco" data-cancelar>Cancelar ocorrência</button></div>';
  }
  conteudo.innerHTML = html;
  ligarFechar();
  $('[data-ver-local]', conteudo).onclick = () => centralizar(o.lat, o.lng, 17);
  const bv = $('[data-abrir-vt]', conteudo);
  if (bv) bv.onclick = () => abrirViatura(bv.dataset.abrirVt);
  const bc = $('[data-cancelar]', conteudo);
  if (bc) bc.onclick = () => cancelarOcorrencia(o.id);
  if (o.situacao === 'aberta') {
    desenharOpcoes();
    atualizarBotaoPrincipal();
    $('#btn-principal', conteudo).onclick = () => despacharOcorrencia(o);
    calcularEtas({ lat: o.lat, lng: o.lng });
  }
  $$('[data-radio]', conteudo).forEach((b) => { b.onclick = () => registrarRadio(o, d, b.dataset.radio); });
}

async function despacharOcorrencia(o) {
  const m = viaturaMarcada();
  if (!m) return;
  if (!await dialogo({ titulo: `Despachar ${m.v.prefixo}?`, texto: `${o.numero} · ${tituloOc(o)} — a guarnição da ${m.v.prefixo} recebe o chamado no app.`, confirmar: m.fora ? 'Pôr em serviço e despachar' : 'Despachar' })) return;
  const b = $('#btn-principal', conteudo);
  b.disabled = true;
  try {
    if (m.fora) await rpc('colocar_em_servico', { p_viatura_id: m.v.id, p_client_id: novoClientId() });
    await rpc('despachar', { p_ocorrencia_id: o.id, p_viatura_id: m.v.id, p_client_id: novoClientId() });
    aviso(`${m.v.prefixo} despachada para ${o.numero}. Aguardando aceite.`, 'ok');
    E.escolha = undefined;
    await recarregar();
  } catch (e) { avisoErro(e); b.disabled = false; }
}

async function cancelarOcorrencia(id) {
  const o = porId(E.ocorrencias)[id];
  if (!o) return;
  const d = despachoDe(id);
  const v = d && porId(E.viaturas)[d.viatura_id];
  const motivo = await dialogo({
    titulo: `Cancelar ${o.numero}?`,
    texto: `${tituloOc(o)}.${v ? ` A ${v.prefixo} é liberada e a guarnição é avisada.` : ''} Nada é apagado: fica registrado com o motivo.`,
    opcoes: MOTIVOS_CANCELAMENTO, campo: 'Observação (obrigatória em “Outro”)', confirmar: 'Cancelar ocorrência', perigo: true,
  });
  if (!motivo) return;
  try {
    await rpc('cancelar_ocorrencia', { p_ocorrencia_id: id, p_motivo: motivo, p_client_id: novoClientId() });
    aviso(`${o.numero} cancelada${v ? `; ${v.prefixo} disponível` : ''}.`, 'ok');
    await recarregar();
  } catch (e) { avisoErro(e); }
}

async function registrarRadio(o, d, tipo) {
  try {
    const cid = novoClientId();
    if (tipo === 'aceitar') {
      if (!await dialogo({ titulo: 'Registrar aceite recebido por rádio?' })) return;
      await rpc('responder_despacho', { p_despacho_id: d.id, p_aceitar: true, p_client_id: cid });
    } else if (tipo === 'recusar') {
      const motivo = await dialogo({ titulo: 'Recusa recebida por rádio', opcoes: MOTIVOS_RECUSA, campo: 'Observação', confirmar: 'Registrar recusa' });
      if (!motivo) return;
      await rpc('responder_despacho', { p_despacho_id: d.id, p_aceitar: false, p_motivo: motivo, p_client_id: cid });
    } else if (tipo === 'desfecho') {
      const r = await dialogoDesfecho(o);
      if (!r) return;
      await rpc('encerrar_ocorrencia', { p_ocorrencia_id: o.id, p_desfecho: r.desfecho, p_hospital_id: r.hospital || null, p_observacao: r.observacao, p_client_id: cid });
    } else {
      if (!await dialogo({ titulo: `Registrar “${TIPOS_EVENTO[tipo]}” informado por rádio?` })) return;
      await rpc('registrar_evento', { p_ocorrencia_id: o.id, p_tipo: tipo, p_client_id: cid });
    }
    aviso('Registrado.', 'ok');
    await recarregar();
  } catch (e) { avisoErro(e); }
}

function dialogoDesfecho(o) {
  return new Promise((resolver) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo';
    dlg.innerHTML = `<form method="dialog"><h2>Desfecho de ${esc(o.numero)}</h2>
      <label>Desfecho<select name="desfecho" required><option value="">Escolha…</option>${Object.entries(DESFECHOS).map(([k, v]) => `<option value="${k}">${esc(v.rotulo)}</option>`).join('')}</select></label>
      <label class="oculto" data-hosp>Hospital de destino<select name="hospital"><option value="">Escolha…</option>${E.hospitais.map((h) => `<option value="${h.id}">${esc(h.nome)}</option>`).join('')}</select></label>
      <label>Observação<textarea name="observacao" rows="2"></textarea></label>
      <div class="acoes"><button type="button" class="botao secundario" data-voltar>Voltar</button><button class="botao" type="submit">Registrar</button></div></form>`;
    document.body.appendChild(dlg);
    const f = dlg.querySelector('form');
    let r = null;
    f.desfecho.onchange = () => { const x = DESFECHOS[f.desfecho.value]?.exigeHospital; dlg.querySelector('[data-hosp]').classList.toggle('oculto', !x); f.hospital.required = Boolean(x); };
    dlg.querySelector('[data-voltar]').onclick = () => dlg.close();
    f.onsubmit = (ev) => { ev.preventDefault(); r = { desfecho: f.desfecho.value, hospital: f.hospital.value, observacao: f.observacao.value }; dlg.close(); };
    dlg.addEventListener('close', () => { dlg.remove(); resolver(r); });
    dlg.showModal();
  });
}

// ---------------------------------------------------------------- viatura
function renderViatura() {
  const v = porId(E.viaturas)[E.ctx.id];
  if (!v) { fecharContexto(); return; }
  const g = guarnicao(v);
  const d = despachoDaViatura(v.id);
  const o = d && porId(E.ocorrencias)[d.ocorrencia_id];
  const base = porId(E.bases)[v.base_id];
  let html = cabeca(esc(TIPOS_VIATURA[v.tipo] || v.tipo), `${ICONE_TIPO[v.tipo] || '🚑'} ${esc(v.prefixo)}`,
    chipSitVt(v.situacao) + (v.situacao === 'disponivel' ? chip('Pode ser despachada', '#15803d') : ''));
  html += '<div class="cd-corpo">';
  if (o) {
    html += `<div class="cd-sec"><div class="cd-sec-t">Ocorrência atual</div><button class="cd-oc" data-oc="${o.id}" style="--cp:${PRIORIDADES[o.prioridade]?.cor};margin:0">
      <div style="min-width:0"><div class="num">${esc(o.numero)}</div><div class="t">${esc(tituloOc(o))}</div><div class="e">${esc(partesEndereco(o.endereco).p)}</div></div>
      <div class="r">${chipSitOc(o.situacao)}</div></button></div>`;
  }
  html += `<div class="cd-sec"><div class="cd-sec-t">Guarnição vinculada</div>
    ${v.situacao === 'fora_de_servico' ? '<div class="cd-alerta cinza" style="margin:0">Fora de serviço: sem turno aberto.</div>'
      : `${g.aparelhos ? `<div class="cd-alerta verde" style="margin:0">📱 ${g.aparelhos} aparelho(s) da guarnição no app — recebem o chamado.</div>` : '<div class="cd-alerta vermelho" style="margin:0">Nenhum aparelho da guarnição entrou no app. Despacho só por rádio.</div>'}
        ${g.equipe.length ? `<ul class="cd-guarnicao">${g.equipe.map((p) => `<li>${esc(p.nome)}<span>${esc(p.funcao || '')}</span></li>`).join('')}</ul>` : '<p class="suave" style="font-size:.85rem;margin:.6rem 0 0">Equipe não informada no turno.</p>'}`}
  </div>`;
  html += `<div class="cd-sec"><div class="cd-sec-t">Informações</div><dl class="cd-info">
    <dt>Base</dt><dd>${esc(base?.nome || '—')}</dd>
    <dt>Turno</dt><dd>${g.t ? `desde ${dataHora(g.t.inicio)}` : '—'}</dd>
    <dt>Posição</dt><dd>${v.ultima_posicao_em ? `último toque às ${hora(v.ultima_posicao_em).slice(0, 5)}` : base ? 'na base (sem toque ainda)' : '—'}</dd>
    ${v.motivo_indisponivel ? `<dt>Motivo</dt><dd>${esc(v.motivo_indisponivel)}</dd>` : ''}
  </dl></div></div>`;
  let botoes = '';
  if (v.situacao === 'fora_de_servico') botoes = '<button class="cd-btn-principal verde" data-acao-vt="servico">Colocar em serviço</button>';
  else if (v.situacao === 'disponivel') botoes = '<div class="cd-acoes-sec"><button class="botao secundario" data-acao-vt="indisponivel">Indisponível</button><button class="botao secundario" data-acao-vt="retirar">Tirar de serviço</button></div>';
  else if (v.situacao === 'indisponivel') botoes = '<button class="cd-btn-principal verde" data-acao-vt="disponivel">Voltar a ficar disponível</button><button class="botao secundario bloco" data-acao-vt="retirar">Tirar de serviço</button>';
  if (botoes) html += `<div class="cd-rodape">${botoes}</div>`;
  conteudo.innerHTML = html;
  ligarFechar();
  $$('[data-oc]', conteudo).forEach((b) => { b.onclick = () => abrirOcorrencia(b.dataset.oc); });
  $$('[data-acao-vt]', conteudo).forEach((b) => { b.onclick = () => acaoViatura(v, b.dataset.acaoVt); });
}

async function acaoViatura(v, acao) {
  try {
    if (acao === 'indisponivel') {
      const motivo = await dialogo({ titulo: `${v.prefixo} indisponível`, opcoes: MOTIVOS_INDISPONIVEL, campo: 'Observação (opcional)', confirmar: 'Marcar indisponível' });
      if (!motivo) return;
      await rpc('definir_situacao_viatura', { p_viatura_id: v.id, p_situacao: 'indisponivel', p_motivo: motivo, p_client_id: novoClientId() });
    } else if (acao === 'disponivel') {
      await rpc('definir_situacao_viatura', { p_viatura_id: v.id, p_situacao: 'disponivel', p_motivo: null, p_client_id: novoClientId() });
    } else if (acao === 'servico') {
      await rpc('colocar_em_servico', { p_viatura_id: v.id, p_client_id: novoClientId() });
    } else if (acao === 'retirar') {
      if (!await dialogo({ titulo: `Tirar ${v.prefixo} de serviço?`, texto: 'O turno é encerrado e a viatura não pode ser despachada até voltar ao serviço.', confirmar: 'Tirar de serviço' })) return;
      await rpc('retirar_de_servico', { p_viatura_id: v.id, p_motivo: null, p_client_id: novoClientId() });
    }
    aviso(`${v.prefixo}: situação atualizada.`, 'ok');
    await recarregar();
  } catch (e) { avisoErro(e); }
}

// ---------------------------------------------------------------- cadastro rápido de viatura (gestor)
function abrirCadastroViatura() {
  E.ctx = { tipo: 'cadastro' };
  removerPonto();
  mostrarPainel();
  renderCadastroViatura();
}
function renderCadastroViatura() {
  conteudo.innerHTML = `${cabeca('Gestão', 'Cadastrar viatura')}<div class="cd-corpo"><form id="form-vt" class="cd-sec">
    <label class="cd-campo">Prefixo<input name="prefixo" required placeholder="USA-01, USB-03, ABTR-02"></label>
    <label class="cd-campo">Tipo<select name="tipo">${Object.entries(TIPOS_VIATURA).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select></label>
    <label class="cd-campo">Base<select name="base"><option value="">— sem base —</option>${E.bases.map((b) => `<option value="${b.id}">${esc(b.nome)}</option>`).join('')}</select></label>
    <label class="cd-campo" style="display:flex;gap:8px;align-items:center;color:var(--texto)"><input type="checkbox" name="servico" checked style="width:auto;margin:0"> Já colocar em serviço</label>
    <p class="suave" style="font-size:.82rem">A base mostra a viatura no mapa antes do primeiro toque com GPS. Bases e hospitais: <a href="#cadastro-bases">Cadastros</a>.</p>
  </form></div><div class="cd-rodape"><button class="cd-btn-principal" form="form-vt" type="submit">Salvar viatura</button></div>`;
  ligarFechar();
  const f = $('#form-vt');
  f.prefixo.focus();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const id = await rpc('salvar_viatura', { p_id: null, p_prefixo: f.prefixo.value, p_tipo: f.tipo.value, p_base_id: f.base.value || null, p_ativa: true });
      if (f.servico.checked) await rpc('colocar_em_servico', { p_viatura_id: id, p_client_id: novoClientId() });
      aviso(`${f.prefixo.value.toUpperCase()} cadastrada${f.servico.checked ? ' e em serviço' : ''}.`, 'ok');
      f.prefixo.value = '';
      f.prefixo.focus();
      await recarregar();
    } catch (e) { avisoErro(e); }
  };
}

// ---------------------------------------------------------------- abrir contextos
function abrirOcorrencia(id) {
  if (E.ctx?.tipo !== 'oc' || E.ctx.id !== id) { E.escolha = undefined; E.eventos = []; }
  removerPonto();
  E.ctx = { tipo: 'oc', id };
  mostrarPainel();
  renderOcorrencia();
  renderLista();
  renderMapa();
  const o = porId(E.ocorrencias)[id];
  if (o) setTimeout(() => centralizar(o.lat, o.lng, Math.max(mapa.getZoom(), 15)), 60);
  carregarEventos().then(() => { if (E.ctx?.tipo === 'oc' && E.ctx.id === id) renderContexto(); });
}

function abrirViatura(id) {
  removerPonto();
  E.ctx = { tipo: 'vt', id };
  mostrarPainel();
  renderViatura();
  renderLista();
  renderMapa();
  const p = posicaoViatura(porId(E.viaturas)[id]);
  if (p) setTimeout(() => centralizar(p.lat, p.lng, Math.max(mapa.getZoom(), 14)), 60);
}

// ===================================================================== local do novo atendimento (gota)
function removerPonto() {
  if (marcadorNovo) { mapa.removeLayer(marcadorNovo); marcadorNovo = null; }
  E.ponto = null;
}

function abrirNovo(ponto) {
  const continuando = E.ctx?.tipo === 'novo';
  E.ponto = ponto;
  E.escolha = undefined;
  if (!continuando || !E.inicioAtendimento) E.inicioAtendimento = new Date().toISOString();
  E.clientIdForm = novoClientId();
  E.ctx = { tipo: 'novo' };
  if (!marcadorNovo) {
    marcadorNovo = L.marker([ponto.lat, ponto.lng], { icon: iconeNovoPonto(), draggable: true, zIndexOffset: 3000 }).addTo(mapa);
    marcadorNovo.bindTooltip('Arraste para o ponto exato', { direction: 'top', offset: [0, -42] });
    marcadorNovo.on('dragend', async () => {
      const ll = marcadorNovo.getLatLng();
      Object.assign(E.ponto, { lat: ll.lat, lng: ll.lng, precisao: 'manual', perto: null });
      const c = $('#end-coord'); if (c) c.textContent = `${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}`;
      const pr = $('#precisao'); if (pr) pr.innerHTML = htmlPrecisao();
      calcularEtas(E.ponto);
      desenharOpcoes(); atualizarBotaoPrincipal();
      renderMapa();
      const perto = await enderecoDe(ll.lat, ll.lng);
      if (perto && E.ponto && E.ponto.lat === ll.lat) {
        E.ponto.perto = partesEndereco(perto).p;
        if (!E.ponto.endereco) {
          E.ponto.endereco = perto;
          const desc = $('#form-novo')?.descricao?.value || '';
          renderNovo();
          if (desc) $('#form-novo').descricao.value = desc;
          return;
        }
        const pr2 = $('#precisao'); if (pr2) pr2.innerHTML = htmlPrecisao();
      }
    });
  } else {
    marcadorNovo.setLatLng([ponto.lat, ponto.lng]);
  }
  mostrarPainel();
  renderNovo();
  renderLista();
  renderMapa();
  setTimeout(() => centralizar(ponto.lat, ponto.lng, Math.max(mapa.getZoom(), 17)), 60);
}

async function marcarPonto(lat, lng) {
  abrirNovo({ lat, lng, endereco: '', precisao: 'manual' });
  const end = await enderecoDe(lat, lng);
  if (end && E.ctx?.tipo === 'novo' && E.ponto && !E.ponto.editado && E.ponto.lat === lat) {
    E.ponto.endereco = end;
    const desc = $('#form-novo')?.descricao?.value || '';
    renderNovo();
    if (desc) $('#form-novo').descricao.value = desc;
  }
}

async function enderecoDe(lat, lng) {
  try {
    const r = await fetch(`/api/geocodificar?lat=${lat}&lng=${lng}`);
    const d = await r.json();
    return d.resultados?.[0]?.rotulo || null;
  } catch { return null; }
}

// Marcar clicando no mapa
$('#btn-marcar').onclick = () => (E.marcando ? pararMarcacao() : iniciarMarcacao());
$('#cancelar-marcar').onclick = pararMarcacao;
function iniciarMarcacao() {
  E.marcando = true;
  document.body.classList.add('marcando');
  $('#btn-marcar').classList.add('ativo');
  $('#dica-marcar').classList.remove('oculto');
  if (ehCelular()) definirNav('mapa');
}
function pararMarcacao() {
  E.marcando = false;
  document.body.classList.remove('marcando');
  $('#btn-marcar').classList.remove('ativo');
  $('#dica-marcar').classList.add('oculto');
}

// ===================================================================== busca de endereço
const campo = $('#busca');
const caixaSug = $('#sugestoes');
let tempoBusca = null;
let resultados = [];
let ativo = -1;

campo.addEventListener('focus', () => { if (!E.sessaoBusca) E.sessaoBusca = novoClientId().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32); });
campo.addEventListener('input', () => {
  clearTimeout(tempoBusca);
  const q = campo.value.trim();
  if (q.length < 3) { fecharSug(); return; }
  // link colado ou coordenada: busca na hora; texto: espera a pessoa parar de digitar
  tempoBusca = setTimeout(() => buscar(q), /^https?:|^-?\d{1,2}[.,]\d/.test(q) ? 50 : 450);
});
campo.addEventListener('keydown', (ev) => {
  const aberta = !caixaSug.classList.contains('oculto');
  if (ev.key === 'ArrowDown' && aberta) { ativo = Math.min(ativo + 1, resultados.length - 1); marcarAtivo(); ev.preventDefault(); } else if (ev.key === 'ArrowUp' && aberta) { ativo = Math.max(ativo - 1, 0); marcarAtivo(); ev.preventDefault(); } else if (ev.key === 'Enter') {
    ev.preventDefault();
    if (aberta && ativo >= 0 && resultados[ativo]) escolher(ativo);
    else if (campo.value.trim().length >= 3) { clearTimeout(tempoBusca); buscar(campo.value.trim()); }
  } else if (ev.key === 'Escape') { fecharSug(); campo.blur(); }
});
document.addEventListener('click', (ev) => { if (!ev.target.closest('.cd-busca')) fecharSug(); });

const ICONE_RES = { cep: '✉️', coordenada: '🎯', link: '🔗', sugestao: '📍' };
function seloRes(x) {
  if (x.tipo === 'cep') return '<span class="selo selo-cep">CEP</span>';
  if (x.tipo === 'link') return '<span class="selo selo-ok">Google Maps</span>';
  if (x.tipo === 'coordenada') return '<span class="selo selo-ok">coordenada</span>';
  if (x.aproximado) return '<span class="selo selo-aprox">nº aproximado</span>';
  if (x.exato) return '<span class="selo selo-ok">nº exato</span>';
  return '';
}

async function buscar(q) {
  caixaSug.innerHTML = '<button class="cd-sug" disabled><span class="ico">⏳</span><span class="txt">Buscando…</span></button>';
  caixaSug.classList.remove('oculto');
  try {
    const r = await fetch(`/api/geocodificar?q=${encodeURIComponent(q)}${E.sessaoBusca ? `&sessao=${E.sessaoBusca}` : ''}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.erro);
    if (campo.value.trim() !== q) return;
    resultados = d.resultados || [];
    ativo = resultados.length ? 0 : -1;
    const rodape = config.buscaProvedor === 'osm'
      ? '<div class="cd-sug-rodape">Número não aparece ou está aproximado? Abra o endereço no <b>Google Maps</b>, toque em <b>Compartilhar → Copiar link</b> e cole aqui: o app marca o ponto exato.</div>'
      : '<div class="cd-sug-rodape">Também aceita CEP, coordenada (-25.43, -49.27) ou link do Google Maps.</div>';
    caixaSug.innerHTML = (resultados.length
      ? resultados.map((x, i) => `<button class="cd-sug" data-i="${i}" role="option"><span class="ico">${ICONE_RES[x.tipo] || '📍'}</span>
          <span class="txt"><span class="p">${esc(x.principal || x.rotulo)}${seloRes(x)}</span>${x.secundario ? `<span class="s">${esc(x.secundario)}</span>` : ''}</span></button>`).join('')
      : '<button class="cd-sug" disabled><span class="ico">🔍</span><span class="txt"><span class="p">Nada encontrado</span><span class="s">Confira o nome da rua, tente o CEP, cole o link do Google Maps ou use “Marcar no mapa”.</span></span></button>')
      + rodape;
    $$('[data-i]', caixaSug).forEach((b) => { b.onclick = () => escolher(Number(b.dataset.i)); });
    marcarAtivo();
  } catch (e) {
    caixaSug.innerHTML = `<button class="cd-sug" disabled><span class="ico">⚠️</span><span class="txt">${esc(e.message || 'Falha na busca')}</span></button>`;
  }
}
function marcarAtivo() { $$('[data-i]', caixaSug).forEach((b, i) => b.classList.toggle('ativo', i === ativo)); }
function fecharSug() { caixaSug.classList.add('oculto'); ativo = -1; }

async function escolher(i) {
  let r = resultados[i];
  if (!r) return;
  fecharSug();
  if (r.place_id && r.lat == null) {
    try {
      const resp = await fetch(`/api/geocodificar?place_id=${encodeURIComponent(r.place_id)}${E.sessaoBusca ? `&sessao=${E.sessaoBusca}` : ''}`);
      const d = await resp.json();
      if (!resp.ok || !d.resultados?.[0]) throw new Error(d.erro || 'endereço sem coordenada');
      r = d.resultados[0];
    } catch (e) { aviso('Não foi possível localizar esse endereço: ' + e.message, 'erro'); return; }
  }
  E.sessaoBusca = null; // a sessão do Google termina ao escolher
  const precisao = r.tipo === 'link' ? 'link' : r.exato ? 'exato' : r.aproximado ? 'aprox' : r.tipo === 'coordenada' ? 'manual' : 'aprox';
  abrirNovo({ lat: r.lat, lng: r.lng, endereco: r.rotulo || r.principal, precisao });
  if (r.tipo === 'cep') aviso('Local do CEP marcado. Inclua o número em “Editar endereço” e ajuste a gota.', 'info', 8000);
}

// ===================================================================== celular: navegação de baixo
function definirNav(qual) {
  document.body.dataset.nav = qual;
  $$('.cd-nav button').forEach((b) => b.classList.toggle('ativo', b.dataset.nav === qual));
  if (qual !== 'mapa') { E.lista = qual; $$('.cd-segmento button').forEach((b) => b.classList.toggle('ativo', b.dataset.lista === qual)); renderLista(); }
  setTimeout(() => mapa.invalidateSize(), 60);
}
$$('.cd-nav button').forEach((b) => {
  b.onclick = () => {
    if (b.dataset.nav === 'menu') { alternarFolha(); return; }
    fecharFolha();
    fecharModulo();
    definirNav(b.dataset.nav);
  };
});
document.body.dataset.nav = 'mapa';

// ===================================================================== menu lateral e módulos de gestão (dentro da Central)
const MODULOS = {
  'cadastro-viaturas': { titulo: 'Cadastros', aba: 'viaturas', grupo: 'cadastro', gestor: true },
  'cadastro-bases': { titulo: 'Cadastros', aba: 'bases', grupo: 'cadastro', gestor: true },
  'cadastro-hospitais': { titulo: 'Cadastros', aba: 'hospitais', grupo: 'cadastro', gestor: true },
  'cadastro-naturezas': { titulo: 'Cadastros', aba: 'naturezas', grupo: 'cadastro', gestor: true },
  usuarios: { titulo: 'Usuários e papéis', aba: 'usuarios', gestor: true },
  indicadores: { titulo: 'Indicadores e tempos', aba: 'indicadores' },
  historico: { titulo: 'Histórico de ocorrências', aba: 'ocorrencias' },
  auditoria: { titulo: 'Auditoria', aba: 'auditoria', gestor: true },
};
const ABAS_CADASTRO = [['cadastro-viaturas', 'Viaturas'], ['cadastro-bases', 'Bases'], ['cadastro-hospitais', 'Hospitais'], ['cadastro-naturezas', 'Naturezas']];
const modulo = $('#modulo');
const gestao = criarGestao({
  sb, config, conteudo: $('#modulo-corpo'),
  aoMudar: () => { carregarCadastros().then(recarregar).catch(() => {}); },
  aoAbrirOcorrencia: (id) => { fecharModulo(); abrirOcorrencia(id); },
});
let moduloAtual = null;

if (!ehGestor) $$('[data-gestor]').forEach((b) => b.remove());

function marcarTrilho(chave) {
  const alvo = chave?.startsWith('cadastro-') ? 'cadastro-viaturas' : chave;
  $$('.cd-trilho button').forEach((b) => b.classList.toggle('ativo', b.dataset.ir === alvo));
}

function abrirModulo(chave) {
  const m = MODULOS[chave];
  if (!m) return;
  if (m.gestor && !ehGestor) { aviso('Disponível só para o gestor.', 'alerta'); return; }
  moduloAtual = chave;
  fecharFolha();
  $('#modulo-titulo').textContent = m.titulo;
  $('#modulo-sobre').textContent = m.grupo === 'cadastro' || m.gestor ? 'Gestão' : 'Consulta';
  $('#modulo-abas').innerHTML = m.grupo === 'cadastro'
    ? ABAS_CADASTRO.map(([k, r]) => `<button data-aba-mod="${k}" class="${k === chave ? 'ativo' : ''}">${r}</button>`).join('') : '';
  $$('[data-aba-mod]').forEach((b) => { b.onclick = () => abrirModulo(b.dataset.abaMod); });
  modulo.classList.remove('oculto');
  document.body.classList.add('modulo-aberto');
  marcarTrilho(chave);
  if (location.hash !== '#' + chave) history.replaceState(null, '', '#' + chave);
  gestao.abrir(m.aba);
}

function fecharModulo() {
  if (!moduloAtual) return;
  moduloAtual = null;
  modulo.classList.add('oculto');
  document.body.classList.remove('modulo-aberto');
  marcarTrilho('mapa');
  history.replaceState(null, '', location.pathname + location.search);
  setTimeout(() => mapa.invalidateSize(), 60);
}
$('#modulo-fechar').onclick = fecharModulo;
window.addEventListener('hashchange', () => { const k = location.hash.slice(1); if (MODULOS[k]) abrirModulo(k); });

$$('.cd-trilho button').forEach((b) => {
  b.onclick = () => {
    const ir = b.dataset.ir;
    if (ir === 'mapa') { fecharModulo(); return; }
    if (ir === 'ocorrencias' || ir === 'viaturas') {
      fecharModulo();
      if (ir === 'viaturas') E.filtroVt = null;
      mostrarLista(ir);
      marcarTrilho(ir);
      return;
    }
    abrirModulo(ir);
  };
});

// Celular: folha de menu com as mesmas opções do menu lateral
const folha = $('#folha-menu');
function alternarFolha() {
  if (!folha.classList.contains('oculto')) { fecharFolha(); return; }
  const item = (chave, icone, rotulo) => `<button data-folha="${chave}"><svg><use href="#${icone}"/></svg>${rotulo}</button>`;
  folha.innerHTML = '<div class="titulo-folha">Consulta</div>'
    + item('historico', 'i-hist', 'Histórico de ocorrências') + item('indicadores', 'i-graf', 'Indicadores e tempos')
    + (ehGestor ? '<div class="titulo-folha">Gestão</div>' + item('cadastro-viaturas', 'i-cadastro', 'Cadastros') + item('usuarios', 'i-usuarios', 'Usuários e papéis') + item('auditoria', 'i-aud', 'Auditoria') : '')
    + `<div class="titulo-folha">${esc(perfil.nome || 'Conta')}</div><a href="/guarnicao">App da guarnição</a><button data-folha="sair">Sair</button>`;
  $$('[data-folha]', folha).forEach((b) => {
    b.onclick = () => { if (b.dataset.folha === 'sair') sair(); else abrirModulo(b.dataset.folha); };
  });
  folha.classList.remove('oculto');
  $$('.cd-nav button').forEach((b) => b.classList.toggle('ativo', b.dataset.nav === 'menu'));
}
function fecharFolha() { folha.classList.add('oculto'); }

// ===================================================================== atalhos de teclado
document.addEventListener('keydown', (ev) => {
  const digitando = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (ev.key === '/' && !digitando) { ev.preventDefault(); campo.focus(); campo.select(); }
  if (ev.key === 'Escape' && !digitando && !document.querySelector('dialog[open]')) {
    if (moduloAtual) fecharModulo(); else if (E.marcando) pararMarcacao(); else if (E.ctx) fecharContexto();
  }
});

// ===================================================================== cronômetros e alerta de despacho sem aceite
setInterval(() => {
  $$('[data-desde]').forEach((el) => { el.textContent = formatarDuracao(segundosDesde(el.dataset.desde)); });
  const agora = Date.now();
  for (const d of E.despachos) {
    if (d.aceito_em || segundosDesde(d.enviado_em) <= LIMITE_ACEITE) continue;
    if (E.alertados[d.id] && agora - E.alertados[d.id] < 30000) continue;
    const primeiro = !E.alertados[d.id];
    E.alertados[d.id] = agora;
    bipe({ vezes: 2 });
    if (primeiro) {
      const vt = porId(E.viaturas)[d.viatura_id];
      const oc = porId(E.ocorrencias)[d.ocorrencia_id];
      aviso(`${vt?.prefixo || 'Viatura'} não aceitou ${oc?.numero || ''} em ${formatarDuracao(LIMITE_ACEITE)}. Contate por rádio.`, 'alerta', 9000);
      renderIndicadores();
      renderLista();
      if (E.ctx?.tipo === 'oc' && E.ctx.id === d.ocorrencia_id) renderContexto();
    }
  }
}, 1000);

// ===================================================================== início
try {
  await carregarCadastros();
  await recarregar();
  const id = new URLSearchParams(location.search).get('ocorrencia');
  if (id) abrirOcorrencia(id);
  const chave = location.hash.slice(1);
  if (MODULOS[chave]) abrirModulo(chave);
} catch (e) {
  avisoErro(e);
}

// Central do COBOM: mapa, cadastro de ocorrência, fila, viaturas e despacho.
/* global L */
import {
  exigirLogin, rpc, sair, $, $$, esc, aviso, avisoErro, hora, dataHora, segundosDesde, dialogo, bipe, liberarSom,
} from './supa.js';
import {
  PRIORIDADES, SITUACOES_OCORRENCIA, SITUACOES_VIATURA, DESFECHOS, TIPOS_EVENTO, MOTIVOS_RECUSA, MOTIVOS_INDISPONIVEL, MOTIVOS_CANCELAMENTO,
  TIPOS_VIATURA, ordenarFila, sugerirViaturas, distanciaKm, formatarDuracao, formatarDistancia, proximaAcaoGuarnicao, emAndamento, novoClientId,
} from './regras.js';
import { criarMapa, iconeViatura, iconeOcorrencia, iconeLugar, iconeNovoPonto, buscarRota } from './mapa.js';

const { sb, perfil, config } = await exigirLogin(['atendente', 'despachante', 'gestor']);
const LIMITE_ACEITE = config.alertaAceiteSeg || 120;

const E = {
  naturezas: [], bases: [], hospitais: [], viaturas: [], turnos: [], ocorrencias: [], despachos: [], eventos: [],
  aba: 'fila', selecionada: null, modo: null, novoPonto: null, atendimentoIniciadoEm: null, clientIdForm: null,
  rotas: {}, alertados: {}, despachosAnteriores: null,
};

// ------------------------------------------------------------------ topo
$('#nome-usuario').textContent = `${perfil.nome || ''} · ${perfil.papel}`;
if (perfil.papel === 'gestor') $('#link-gestao').classList.remove('oculto');
$('#btn-sair').onclick = sair;
document.addEventListener('click', liberarSom, { once: true });

// ------------------------------------------------------------------ mapa
const mapa = criarMapa('mapa', config.mapaCentro, config.mapaZoom);
const camadaLugares = L.layerGroup().addTo(mapa);
const camadaViaturas = L.layerGroup().addTo(mapa);
const camadaOcorrencias = L.layerGroup().addTo(mapa);
const camadaLigacao = L.layerGroup().addTo(mapa);
let marcadorNovo = null;

mapa.on('contextmenu', (ev) => definirNovoPonto(ev.latlng.lat, ev.latlng.lng, null));

// ------------------------------------------------------------------ dados
const porId = (lista) => Object.fromEntries(lista.map((x) => [x.id, x]));
const despachoAtivoDe = (ocId) => E.despachos.find((d) => d.ocorrencia_id === ocId);
const turnoDe = (vtId) => E.turnos.find((t) => t.viatura_id === vtId);
const nomeNatureza = (o) => o.naturezas?.nome || '—';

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
  detectarRecusas();
  if (E.selecionada) await carregarEventos();
  renderizar();
}

async function carregarEventos() {
  const r = await sb.from('eventos_ocorrencia').select('*').eq('ocorrencia_id', E.selecionada).order('em');
  if (!r.error) E.eventos = r.data;
}

// Avisa quando um despacho some da lista ativa e a ocorrência voltou para "aberta" (recusa)
function detectarRecusas() {
  const atuais = porId(E.despachos);
  if (E.despachosAnteriores) {
    const ocs = porId(E.ocorrencias);
    const vts = porId(E.viaturas);
    for (const d of Object.values(E.despachosAnteriores)) {
      if (!atuais[d.id] && ocs[d.ocorrencia_id]?.situacao === 'aberta') {
        aviso(`${vts[d.viatura_id]?.prefixo || 'Viatura'} RECUSOU a ocorrência ${ocs[d.ocorrencia_id].numero}. Despache outra.`, 'alerta', 10000);
        bipe({ vezes: 2, freq: 600 });
      }
    }
    // Aceite: a guarnição tocou em "Aceitar (QAP)"; a posição do aparelho no aceite já está na viatura
    for (const d of E.despachos) {
      const antes = E.despachosAnteriores[d.id];
      if (!antes || antes.aceito_em || !d.aceito_em) continue;
      const vt = vts[d.viatura_id];
      const oc = ocs[d.ocorrencia_id];
      const comGps = vt && vt.ultima_lat != null && vt.ultima_posicao_em && Math.abs(new Date(vt.ultima_posicao_em) - new Date(d.aceito_em)) < 120000;
      const dist = comGps && oc ? formatarDistancia(distanciaKm({ lat: vt.ultima_lat, lng: vt.ultima_lng }, oc)) : null;
      aviso(`✅ ${vt?.prefixo || 'Viatura'} ACEITOU ${oc?.numero || ''} (QAP) às ${hora(d.aceito_em)}${dist ? ` — está a ${dist} do local` : ' — sem GPS no aceite'}.`, 'ok', 10000);
      bipe({ vezes: 1, freq: 1100 });
      if (comGps && oc && (E.selecionada === oc.id || !E.selecionada)) {
        mapa.fitBounds([[vt.ultima_lat, vt.ultima_lng], [oc.lat, oc.lng]], { padding: [80, 80], maxZoom: 16 });
      }
    }
  }
  E.despachosAnteriores = atuais;
}

let agendado = null;
function agendarRecarga() {
  clearTimeout(agendado);
  agendado = setTimeout(() => recarregar().catch(avisoErro), 250);
}

// ------------------------------------------------------------------ tempo real
const estadoRede = $('#estado-rede');
sb.channel('central')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'ocorrencias' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'despachos' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'viaturas' }, agendarRecarga)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos' }, agendarRecarga)
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'eventos_ocorrencia' }, agendarRecarga)
  .subscribe((status) => {
    const ok = status === 'SUBSCRIBED';
    estadoRede.textContent = ok ? 'ao vivo' : 'reconectando…';
    estadoRede.classList.toggle('off', !ok);
    if (ok) agendarRecarga();
  });
setInterval(() => recarregar().catch(() => {}), 30000); // reserva, caso o tempo real caia

// ------------------------------------------------------------------ lista lateral
// Celular: mostra mapa OU lista (menu de baixo). No computador as duas aparecem juntas.
const telaCentral = $('.central');
const ehCelular = () => window.matchMedia('(max-width: 680px)').matches;
function definirVista(v) {
  if (v === 'mapa') {
    telaCentral.dataset.vista = 'mapa';
  } else {
    telaCentral.dataset.vista = v;
    E.aba = v;
    $$('.abas button').forEach((x) => x.classList.toggle('ativa', x.dataset.aba === v));
    renderLista();
  }
  $$('.nav-movel button').forEach((b) => b.classList.toggle('ativa', b.dataset.vista === v));
  setTimeout(() => mapa.invalidateSize(), 60);
}
$$('.nav-movel button').forEach((b) => { b.onclick = () => definirVista(b.dataset.vista); });
$('#painel-expandir').onclick = () => {
  document.body.classList.toggle('painel-expandido', $('#painel').classList.toggle('expandido'));
};

$$('.abas button').forEach((b) => {
  b.onclick = () => {
    E.aba = b.dataset.aba;
    $$('.abas button').forEach((x) => x.classList.toggle('ativa', x === b));
    renderLista();
  };
});

function etiquetaSituacao(s, mapaSit = SITUACOES_OCORRENCIA) {
  const info = mapaSit[s] || { rotulo: s, cor: '#6b7280' };
  return `<span class="chip" style="--c:${info.cor}">${esc(info.rotulo)}</span>`;
}

// Título da ocorrência: natureza; se a rápida veio sem natureza, o começo do relato
function tituloOc(o) {
  if (o.naturezas?.nome) return o.naturezas.nome;
  if (o.descricao) return o.descricao.length > 60 ? o.descricao.slice(0, 58) + '…' : o.descricao;
  return 'Ocorrência';
}
// Endereço curto (sem bairro/cidade/CEP) para caber na lista
const enderecoCurto = (e) => String(e || '').split(' — ')[0];

function itemOcorrencia(o) {
  const d = despachoAtivoDe(o.id);
  const vt = d && porId(E.viaturas)[d.viatura_id];
  const pendente = d && !d.aceito_em;
  const alerta = pendente && segundosDesde(d.enviado_em) > LIMITE_ACEITE;
  const desde = pendente ? d.enviado_em : o.criada_em;
  const rotuloTempo = pendente ? 'sem aceite' : (o.situacao === 'aberta' ? 'esperando' : 'em andamento');
  const encerrada = !emAndamento(o.situacao);
  const prio = PRIORIDADES[o.prioridade];
  return `<div class="item ${E.selecionada === o.id ? 'selecionado' : ''} ${alerta || (o.situacao === 'aberta' && o.prioridade === 'vermelho') ? 'alerta' : ''}" data-id="${o.id}">
    <div class="barra" style="background:${prio?.cor}"></div>
    <div style="min-width:0">
      <div class="numero">${esc(o.numero)} · ${esc(prio?.rotulo || '')}</div>
      <div class="titulo">${esc(tituloOc(o))}</div>
      <div class="sub">${esc(enderecoCurto(o.endereco))}</div>
      <div class="chips">${etiquetaSituacao(o.situacao)}${vt ? `<span class="chip chip-viatura">🚑 ${esc(vt.prefixo)}</span>` : ''}${o.desfecho && o.situacao !== 'cancelada' ? `<span class="chip" style="--c:#475569">${esc(DESFECHOS[o.desfecho]?.rotulo || '')}</span>` : ''}</div>
      ${o.situacao === 'cancelada' && o.motivo_cancelamento ? `<div class="sub" style="margin-top:.25rem">Motivo: ${esc(o.motivo_cancelamento)}</div>` : ''}
    </div>
    <div class="direita">
      ${encerrada ? `<span>${hora(o.encerrada_em)}</span>`
        : `<span class="cronometro" data-desde="${desde}">${formatarDuracao(segundosDesde(desde))}</span><span>${rotuloTempo}</span>
           <button class="botao secundario pequeno botao-cancelar-item" data-cancelar="${o.id}" title="Cancelar ocorrência">Cancelar</button>`}
    </div>
  </div>`;
}

const EM_ATENDIMENTO = ['empenhada', 'no_local', 'transportando', 'no_hospital'];
const GRUPOS_VIATURA = [
  { chave: 'disponivel', rotulo: 'Disponíveis', cor: SITUACOES_VIATURA.disponivel.cor, filtro: (v) => v.situacao === 'disponivel' },
  { chave: 'atendimento', rotulo: 'Em atendimento', cor: SITUACOES_VIATURA.empenhada.cor, filtro: (v) => EM_ATENDIMENTO.includes(v.situacao) },
  { chave: 'indisponivel', rotulo: 'Indisponíveis', cor: SITUACOES_VIATURA.indisponivel.cor, filtro: (v) => v.situacao === 'indisponivel' },
  { chave: 'fora', rotulo: 'Fora de serviço', cor: SITUACOES_VIATURA.fora_de_servico.cor, filtro: (v) => v.situacao === 'fora_de_servico' },
];

// Viatura em serviço, mas nenhum aparelho da guarnição entrou no turno pelo app
function semGuarnicaoNoApp(v) {
  const t = turnoDe(v.id);
  return v.situacao !== 'fora_de_servico' && (!t || !(t.usuarios || []).length);
}

function itemViatura(v) {
  const t = turnoDe(v.id);
  const base = porId(E.bases)[v.base_id];
  const equipe = t ? (t.equipe || []).map((p) => p.nome).filter(Boolean).join(', ') : '';
  const desp = E.despachos.find((d) => d.viatura_id === v.id);
  const oc = desp && porId(E.ocorrencias)[desp.ocorrencia_id];
  const aparelhos = t ? (t.usuarios || []).length : 0;
  let acoes = '';
  if (v.situacao === 'fora_de_servico') acoes = `<button class="botao verde pequeno" data-acao-vt="servico" data-vt="${v.id}">Colocar em serviço</button>`;
  else if (v.situacao === 'disponivel') acoes = `<button class="botao secundario pequeno" data-acao-vt="indisponivel" data-vt="${v.id}">Indisponível</button><button class="botao secundario pequeno" data-acao-vt="retirar" data-vt="${v.id}">Tirar de serviço</button>`;
  else if (v.situacao === 'indisponivel') acoes = `<button class="botao verde pequeno" data-acao-vt="disponivel" data-vt="${v.id}">Disponível</button><button class="botao secundario pequeno" data-acao-vt="retirar" data-vt="${v.id}">Tirar de serviço</button>`;
  else if (oc) acoes = `<button class="botao azul pequeno" data-ver-oc="${oc.id}">Ver ocorrência</button>`;
  const linhaInfo = oc
    ? `${esc(oc.numero)} · ${esc(tituloOc(oc))}${desp.aceito_em ? '' : ' · <b>aguardando aceite</b>'}`
    : (v.motivo_indisponivel ? esc(v.motivo_indisponivel) : (equipe ? '👥 ' + esc(equipe) : (base ? '🏠 ' + esc(base.nome) : '')));
  return `<div class="item" data-viatura="${v.id}">
    <div class="barra" style="background:${SITUACOES_VIATURA[v.situacao]?.cor}"></div>
    <div style="min-width:0">
      <div class="titulo">${esc(v.prefixo)} <small style="font-weight:600">${esc(v.tipo)}</small></div>
      <div class="chips">${etiquetaSituacao(v.situacao, SITUACOES_VIATURA)}</div>
      ${linhaInfo ? `<div class="sub" style="margin-top:.3rem">${linhaInfo}</div>` : ''}
      ${v.situacao !== 'fora_de_servico' ? `<div class="sub">${aparelhos ? `📱 ${aparelhos} aparelho(s) no app` : '⚠ ninguém da guarnição no app (só rádio)'}</div>` : ''}
    </div>
    <div class="direita">
      ${v.ultima_posicao_em ? `<span title="último toque com posição">📍 ${hora(v.ultima_posicao_em).slice(0, 5)}</span>` : ''}
      <div class="acoes-item" style="flex-direction:column;align-items:flex-end">${acoes}</div>
    </div>
  </div>`;
}

function htmlAbaViaturas() {
  const vts = [...E.viaturas].sort((a, b) => a.prefixo.localeCompare(b.prefixo));
  const filtro = E.filtroViatura || null;
  let html = `<div class="resumo-viaturas">
    ${GRUPOS_VIATURA.map((g) => `<button data-filtro-vt="${g.chave}" class="${filtro === g.chave ? 'ativo' : ''}" style="--c:${g.cor}" title="Filtrar: ${g.rotulo}">
        <b>${vts.filter(g.filtro).length}</b><span>${g.rotulo}</span></button>`).join('')}
  </div>`;
  if (perfil.papel === 'gestor') {
    html += `<div class="barra-acoes-lista"><button class="botao pequeno" id="btn-cadastrar-vt">＋ Cadastrar viatura</button>
      <a class="botao secundario pequeno" href="/gestao#viaturas">Editar cadastros</a></div>`;
  }
  if (!vts.length) {
    return html + `<div class="lista-vazia">Nenhuma viatura cadastrada.${perfil.papel === 'gestor' ? '<br>Clique em “Cadastrar viatura”.' : '<br>Peça ao gestor para cadastrar.'}</div>`;
  }
  for (const g of GRUPOS_VIATURA) {
    if (filtro && filtro !== g.chave) continue;
    const grupo = vts.filter(g.filtro);
    if (!grupo.length) continue;
    html += `<div class="secao-lista">${g.rotulo} · ${grupo.length}</div>` + grupo.map(itemViatura).join('');
  }
  return html;
}

function abrirCadastroViatura() {
  E.modo = 'cadastro';
  E.selecionada = null;
  abrirPainel('Cadastrar viatura', `<form id="form-viatura">
    <label>Prefixo<input name="prefixo" required placeholder="ex.: USA-01, USB-03, ABTR-02"></label>
    <label>Tipo<select name="tipo">${Object.entries(TIPOS_VIATURA).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select></label>
    <label>Base<select name="base"><option value="">— sem base —</option>${E.bases.map((b) => `<option value="${b.id}">${esc(b.nome)}</option>`).join('')}</select></label>
    <label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="servico" style="width:auto" checked> Já colocar em serviço (disponível para despacho)</label>
    <button class="botao" type="submit" style="width:100%">Salvar viatura</button>
    <p class="suave" style="font-size:.85rem">A base serve para mostrar a viatura no mapa antes do primeiro toque com GPS. Cadastre bases e hospitais em <a href="/gestao#bases">Gestão</a>.</p>
  </form>`);
  const f = $('#form-viatura');
  f.prefixo.focus();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const b = f.querySelector('[type=submit]');
    b.disabled = true;
    try {
      const id = await rpc('salvar_viatura', { p_id: null, p_prefixo: f.prefixo.value, p_tipo: f.tipo.value, p_base_id: f.base.value || null, p_ativa: true });
      if (f.servico.checked) await rpc('colocar_em_servico', { p_viatura_id: id, p_client_id: novoClientId() });
      aviso(`Viatura ${f.prefixo.value.toUpperCase()} cadastrada${f.servico.checked ? ' e em serviço' : ''}.`, 'ok');
      await recarregar();
      f.prefixo.value = '';
      f.prefixo.focus();
    } catch (e) { avisoErro(e); } finally { b.disabled = false; }
  };
}

function renderLista() {
  const lista = $('#lista');
  const ativas = ordenarFila(E.ocorrencias.filter((o) => emAndamento(o.situacao)));
  const abertas = ativas.filter((o) => o.situacao === 'aberta');
  const andamento = ativas.filter((o) => o.situacao !== 'aberta');
  const pendentesAlerta = E.despachos.filter((d) => !d.aceito_em && segundosDesde(d.enviado_em) > LIMITE_ACEITE);
  const contFila = $('#cont-fila');
  contFila.textContent = ativas.length;
  contFila.classList.toggle('alerta', abertas.length > 0 || pendentesAlerta.length > 0);
  $('#cont-viaturas').textContent = E.viaturas.filter((v) => v.situacao === 'disponivel').length;
  $('#cont-fila-m').textContent = ativas.length;
  $('#cont-viaturas-m').textContent = E.viaturas.filter((v) => v.situacao === 'disponivel').length;

  let html = '';
  if (E.aba === 'fila') {
    if (!ativas.length) html = '<div class="lista-vazia">Nenhuma ocorrência em andamento.<br><small>Use “+ Novo atendimento” ou busque um endereço.</small></div>';
    if (abertas.length) html += `<div class="secao-lista">Aguardando despacho (${abertas.length})</div>` + abertas.map(itemOcorrencia).join('');
    if (andamento.length) html += `<div class="secao-lista">Em andamento (${andamento.length})</div>` + andamento.map(itemOcorrencia).join('');
  } else if (E.aba === 'viaturas') {
    html = htmlAbaViaturas();
  } else {
    const fechadas = E.ocorrencias.filter((o) => !emAndamento(o.situacao))
      .sort((a, b) => new Date(b.encerrada_em) - new Date(a.encerrada_em));
    html = fechadas.length ? `<div class="secao-lista">Últimas 12 horas</div>` + fechadas.map(itemOcorrencia).join('')
      : '<div class="lista-vazia">Nenhuma ocorrência encerrada nas últimas 12 horas.</div>';
  }
  lista.innerHTML = html;

  $$('[data-id]', lista).forEach((el) => {
    el.onclick = (ev) => { if (!ev.target.closest('button')) selecionar(el.dataset.id); };
  });
  $$('[data-cancelar]', lista).forEach((b) => { b.onclick = () => cancelarOcorrencia(b.dataset.cancelar); });
  $$('[data-viatura]', lista).forEach((el) => {
    el.onclick = (ev) => {
      if (ev.target.closest('button')) return;
      const v = porId(E.viaturas)[el.dataset.viatura];
      const p = posicaoViatura(v);
      if (p) { definirVista('mapa'); mapa.flyTo([p.lat, p.lng], 15); }
      else aviso('Viatura sem posição conhecida (sem toque com GPS e sem base com coordenada).');
    };
  });
  $$('[data-acao-vt]', lista).forEach((b) => { b.onclick = () => acaoViatura(b.dataset.vt, b.dataset.acaoVt); });
  $$('[data-ver-oc]', lista).forEach((b) => { b.onclick = () => selecionar(b.dataset.verOc); });
  $$('[data-filtro-vt]', lista).forEach((b) => {
    b.onclick = () => { E.filtroViatura = E.filtroViatura === b.dataset.filtroVt ? null : b.dataset.filtroVt; renderLista(); };
  });
  const bc = $('#btn-cadastrar-vt');
  if (bc) bc.onclick = abrirCadastroViatura;
}

async function acaoViatura(id, acao) {
  const v = porId(E.viaturas)[id];
  try {
    if (acao === 'indisponivel') {
      const motivo = await dialogo({ titulo: `${v.prefixo} indisponível`, opcoes: MOTIVOS_INDISPONIVEL, campo: 'Observação (opcional)', confirmar: 'Marcar indisponível' });
      if (!motivo) return;
      await rpc('definir_situacao_viatura', { p_viatura_id: id, p_situacao: 'indisponivel', p_motivo: motivo, p_client_id: novoClientId() });
    } else if (acao === 'disponivel') {
      await rpc('definir_situacao_viatura', { p_viatura_id: id, p_situacao: 'disponivel', p_motivo: null, p_client_id: novoClientId() });
    } else if (acao === 'servico') {
      await rpc('colocar_em_servico', { p_viatura_id: id, p_client_id: novoClientId() });
    } else if (acao === 'retirar') {
      if (!await dialogo({ titulo: `Tirar ${v.prefixo} de serviço?`, texto: 'O turno é encerrado e a viatura não pode ser despachada até voltar ao serviço.', confirmar: 'Tirar de serviço' })) return;
      await rpc('retirar_de_servico', { p_viatura_id: id, p_motivo: null, p_client_id: novoClientId() });
    }
    aviso(`${v.prefixo}: situação atualizada.`, 'ok');
    await recarregar();
  } catch (e) { avisoErro(e); }
}

// ------------------------------------------------------------------ mapa: desenho
function posicaoViatura(v) {
  if (!v) return null;
  if (v.ultima_lat != null) return { lat: v.ultima_lat, lng: v.ultima_lng };
  const b = porId(E.bases)[v.base_id];
  return b && b.lat != null ? { lat: b.lat, lng: b.lng } : null;
}

function desenharLugares() {
  camadaLugares.clearLayers();
  for (const h of E.hospitais) if (h.lat != null) L.marker([h.lat, h.lng], { icon: iconeLugar('H', 'hospital') }).bindTooltip(h.nome).addTo(camadaLugares);
  for (const b of E.bases) if (b.lat != null) L.marker([b.lat, b.lng], { icon: iconeLugar('B', 'base') }).bindTooltip(b.nome).addTo(camadaLugares);
}

function renderMapa() {
  camadaViaturas.clearLayers();
  camadaOcorrencias.clearLayers();
  camadaLigacao.clearLayers();
  const dSel = E.selecionada && despachoAtivoDe(E.selecionada);
  for (const v of E.viaturas) {
    if (v.situacao === 'fora_de_servico') continue;
    const p = posicaoViatura(v);
    if (!p) continue;
    L.marker([p.lat, p.lng], { icon: iconeViatura(v.prefixo, v.situacao, dSel && dSel.viatura_id === v.id), zIndexOffset: 500 })
      .bindTooltip(`${v.prefixo} — ${SITUACOES_VIATURA[v.situacao]?.rotulo}${v.ultima_posicao_em ? ' (último toque ' + hora(v.ultima_posicao_em) + ')' : ' (base)'}`)
      .addTo(camadaViaturas);
  }
  for (const o of E.ocorrencias) {
    if (!emAndamento(o.situacao) && o.id !== E.selecionada) continue;
    L.marker([o.lat, o.lng], { icon: iconeOcorrencia(o.prioridade, o.numero.slice(-3), o.id === E.selecionada), zIndexOffset: 1000 })
      .bindTooltip(`${o.numero} · ${nomeNatureza(o)}<br>${esc(o.endereco)}`)
      .on('click', () => selecionar(o.id))
      .addTo(camadaOcorrencias);
  }
  if (dSel) {
    const oc = porId(E.ocorrencias)[E.selecionada];
    const p = posicaoViatura(porId(E.viaturas)[dSel.viatura_id]);
    if (oc && p) L.polyline([[p.lat, p.lng], [oc.lat, oc.lng]], { color: '#1565c0', dashArray: '6 8', weight: 3 }).addTo(camadaLigacao);
    const qap = eventoAceite();
    if (oc && qap && qap.lat != null) {
      L.circleMarker([qap.lat, qap.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#2e7d32', fillOpacity: 1 })
        .bindTooltip(`QAP ${hora(qap.em)}`, { permanent: true, direction: 'top', offset: [0, -6] }).addTo(camadaLigacao);
    }
    if (oc && oc.hospital_id && ['transportando', 'no_hospital'].includes(oc.situacao)) {
      const h = porId(E.hospitais)[oc.hospital_id];
      if (h && h.lat != null) L.polyline([[oc.lat, oc.lng], [h.lat, h.lng]], { color: '#00838f', dashArray: '4 6', weight: 3 }).addTo(camadaLigacao);
    }
  }
}

function renderizar() {
  renderLista();
  renderMapa();
  if (E.modo === 'detalhe') renderDetalhe();
}

// ------------------------------------------------------------------ busca de endereço
const campoBusca = $('#busca');
const caixaSugestoes = $('#sugestoes');
let tempoBusca = null;
let resultadosBusca = [];
let ativoBusca = -1;

campoBusca.addEventListener('input', () => {
  clearTimeout(tempoBusca);
  const q = campoBusca.value.trim();
  if (q.length < 3) { fecharSugestoes(); return; }
  tempoBusca = setTimeout(() => buscarEndereco(q), 550);
});
campoBusca.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && (caixaSugestoes.classList.contains('oculto') || ativoBusca < 0)) {
    ev.preventDefault();
    clearTimeout(tempoBusca);
    if (campoBusca.value.trim().length >= 3) buscarEndereco(campoBusca.value.trim());
    return;
  }
  if (caixaSugestoes.classList.contains('oculto')) return;
  if (ev.key === 'ArrowDown') { ativoBusca = Math.min(ativoBusca + 1, resultadosBusca.length - 1); marcarAtivo(); ev.preventDefault(); }
  if (ev.key === 'ArrowUp') { ativoBusca = Math.max(ativoBusca - 1, 0); marcarAtivo(); ev.preventDefault(); }
  if (ev.key === 'Enter' && ativoBusca >= 0) { escolherResultado(ativoBusca); ev.preventDefault(); }
  if (ev.key === 'Escape') fecharSugestoes();
});
document.addEventListener('click', (ev) => { if (!ev.target.closest('.busca')) fecharSugestoes(); });

async function buscarEndereco(q) {
  caixaSugestoes.innerHTML = '<button disabled>Buscando…</button>';
  caixaSugestoes.classList.remove('oculto');
  try {
    const r = await fetch('/api/geocodificar?q=' + encodeURIComponent(q));
    const d = await r.json();
    if (!r.ok) throw new Error(d.erro);
    if (campoBusca.value.trim() !== q) return;
    resultadosBusca = d.resultados || [];
    ativoBusca = resultadosBusca.length ? 0 : -1;
    const selo = (x) => (x.tipo === 'cep' ? '<span class="selo selo-cep">CEP</span>'
      : x.tipo === 'coordenada' ? '<span class="selo selo-ok">coordenada</span>'
        : x.aproximado ? '<span class="selo selo-aprox" title="O número não existe no mapa: a gota fica na rua e você ajusta">nº aproximado</span>'
          : x.exato ? '<span class="selo selo-ok">nº exato</span>' : '');
    caixaSugestoes.innerHTML = resultadosBusca.length
      ? resultadosBusca.map((x, i) => `<button data-i="${i}" role="option"><span class="linha-principal">${esc(x.principal || x.rotulo)}</span>${selo(x)}
          ${x.secundario ? `<span class="linha-sec">${esc(x.secundario)}</span>` : ''}</button>`).join('')
        + (config.buscaProvedor === 'osm'
          ? '<div class="dica-busca">Busca gratuita (OpenStreetMap): o número da casa pode ser <b>aproximado</b>. Confira no Google Maps e, se precisar, cole a coordenada do Google aqui (ex.: -25.4305, -49.2699).</div>'
          : '<div class="dica-busca">Digite com número, o CEP ou a coordenada.</div>')
      : '<button disabled>Nada encontrado. Confira o nome da rua, tente o CEP, ou clique com o botão direito no mapa para marcar o ponto.</button>';
    $$('[data-i]', caixaSugestoes).forEach((b) => { b.onclick = () => escolherResultado(Number(b.dataset.i)); });
    marcarAtivo();
  } catch (e) {
    caixaSugestoes.innerHTML = `<button disabled>${esc(e.message || 'Falha na busca')}</button>`;
  }
}

function marcarAtivo() {
  $$('[data-i]', caixaSugestoes).forEach((b, i) => b.classList.toggle('ativo', i === ativoBusca));
}

function fecharSugestoes() {
  caixaSugestoes.classList.add('oculto');
  ativoBusca = -1;
}

async function escolherResultado(i) {
  let r = resultadosBusca[i];
  if (!r) return;
  fecharSugestoes();
  if (r.place_id && r.lat == null) {
    // Sugestão do Google: busca a coordenada exata do lugar escolhido
    try {
      const resp = await fetch('/api/geocodificar?place_id=' + encodeURIComponent(r.place_id));
      const d = await resp.json();
      if (!resp.ok || !d.resultados?.[0]) throw new Error(d.erro || 'Endereço sem coordenada');
      r = { ...d.resultados[0], rotulo: d.resultados[0].rotulo || r.rotulo };
    } catch (e) { aviso('Não foi possível localizar esse endereço: ' + e.message, 'erro'); return; }
  }
  definirVista('mapa');
  definirNovoPonto(r.lat, r.lng, r.rotulo, { exato: Boolean(r.exato), aproximado: Boolean(r.aproximado) });
  if (r.aproximado) aviso('Esse número não está no mapa: a gota foi colocada na rua. Arraste a gota até o ponto exato.', 'alerta', 9000);
  else if (r.tipo === 'cep') aviso('Local do CEP marcado. Complete o número no campo Endereço e ajuste a gota se precisar.', 'info', 8000);
}

async function enderecoDe(lat, lng) {
  try {
    const r = await fetch(`/api/geocodificar?lat=${lat}&lng=${lng}`);
    const d = await r.json();
    return d.resultados?.[0]?.rotulo || null;
  } catch { return null; }
}

// ------------------------------------------------------------------ nova ocorrência
function popupNovoPonto() {
  const end = E.novoPonto?.endereco;
  return `<div style="min-width:240px;max-width:280px">
    <div style="font-weight:700;line-height:1.3">${esc(enderecoCurto(end) || 'Local marcado')}</div>
    ${end && end.includes(' — ') ? `<div class="suave" style="font-size:.8rem">${esc(end.split(' — ').slice(1).join(' — '))}</div>` : ''}
    ${E.novoPonto?.aproximado ? '<div class="aviso-precisao" style="margin:.5rem 0 0">Número aproximado: arraste a gota até o ponto exato.</div>' : ''}
    <div style="display:flex;gap:.4rem;margin-top:.7rem">
      <button class="botao pequeno" data-popup="rapida" style="flex:1">＋ Criar ocorrência aqui</button>
    </div>
    <div style="margin-top:.45rem;font-size:.78rem"><a href="${linkConferir()}" target="_blank" rel="noopener">Conferir no Google Maps</a> · arraste a gota para corrigir</div>
  </div>`;
}

// Abre o mesmo endereço no Google Maps, para o atendente comparar com a gota
function linkConferir() {
  const f = $('#form-ocorrencia');
  const texto = (f?.endereco?.value || E.novoPonto?.endereco || '').split(' — ').slice(0, 2).join(', ');
  return texto ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(texto)}`
    : `https://www.google.com/maps/search/?api=1&query=${E.novoPonto?.lat},${E.novoPonto?.lng}`;
}

// Botões do balão da gota (delegação: o conteúdo do balão é redesenhado quando o endereço chega)
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-popup]');
  if (!b) return;
  mapa.closePopup();
  if (b.dataset.popup === 'rapida') abrirFormularioRapido();
  else { E.atendimentoIniciadoEm = E.atendimentoIniciadoEm || new Date().toISOString(); abrirFormulario(); }
});

const emFormulario = () => E.modo === 'nova' || E.modo === 'rapida';

function definirNovoPonto(lat, lng, endereco, precisao = {}) {
  E.novoPonto = { lat, lng, endereco, exato: Boolean(precisao.exato), aproximado: Boolean(precisao.aproximado) };
  if (!marcadorNovo) {
    marcadorNovo = L.marker([lat, lng], { icon: iconeNovoPonto(), draggable: true, zIndexOffset: 2000 }).addTo(mapa);
    marcadorNovo.bindPopup(popupNovoPonto(), { offset: [0, -40], autoPan: true });
    marcadorNovo.on('dragend', async () => {
      const p = marcadorNovo.getLatLng();
      E.novoPonto = { ...E.novoPonto, lat: p.lat, lng: p.lng, aproximado: false, ajustado: true };
      const avisoP = $('#form-ocorrencia .aviso-precisao');
      if (avisoP) { avisoP.className = 'aviso-precisao ok'; avisoP.textContent = '✓ Ponto ajustado à mão.'; }
      atualizarCamposPonto();
      if (!emFormulario()) marcadorNovo.openPopup();
      const end = await enderecoDe(p.lat, p.lng);
      if (end && E.novoPonto) { E.novoPonto.endereco = end; atualizarCamposPonto(true); }
    });
  } else {
    marcadorNovo.setLatLng([lat, lng]);
  }
  marcadorNovo.setPopupContent(popupNovoPonto());
  centralizarVisivel(lat, lng, Math.max(mapa.getZoom(), 17));
  if (emFormulario()) atualizarCamposPonto(Boolean(endereco));
  else setTimeout(() => marcadorNovo && marcadorNovo.openPopup(), 350);
  if (!endereco) {
    enderecoDe(lat, lng).then((end) => { if (end && E.novoPonto) { E.novoPonto.endereco = end; atualizarCamposPonto(true); } });
  }
}

function atualizarCamposPonto(trocarEndereco = false) {
  if (marcadorNovo) marcadorNovo.setPopupContent(popupNovoPonto());
  const f = $('#form-ocorrencia');
  if (!f || !E.novoPonto) return;
  f.querySelector('[data-coord]').textContent = `${E.novoPonto.lat.toFixed(6)}, ${E.novoPonto.lng.toFixed(6)}`;
  if (trocarEndereco && E.novoPonto.endereco && !f.endereco.dataset.editado) f.endereco.value = E.novoPonto.endereco;
  if (E.modo === 'rapida') desenharEscolhaViatura();
}

function removerNovoPonto() {
  if (marcadorNovo) { mapa.removeLayer(marcadorNovo); marcadorNovo = null; }
  E.novoPonto = null;
}

function abrirPainel(titulo, html) {
  if (ehCelular() && telaCentral.dataset.vista !== 'mapa') definirVista('mapa');
  $('#painel-titulo').textContent = titulo;
  $('#painel-conteudo').innerHTML = html;
  $('#painel').classList.remove('oculto');
  $('.central-corpo').classList.add('com-painel');
  document.body.classList.add('painel-aberto');
}

// Centraliza um ponto na parte do mapa que o painel não cobre (lado esquerdo no computador, metade de cima no celular)
function centralizarVisivel(lat, lng, zoom) {
  const z = zoom ?? mapa.getZoom();
  mapa.invalidateSize();
  const tam = mapa.getSize();
  const painel = $('#painel');
  let dx = 0;
  let dy = 0;
  if (!painel.classList.contains('oculto')) {
    if (ehCelular()) dy = Math.min(painel.offsetHeight, tam.y * 0.7) / 2;
    else dx = Math.min(painel.offsetWidth, tam.x * 0.6) / 2;
  }
  const centro = mapa.unproject(mapa.project([lat, lng], z).add([dx, dy]), z);
  mapa.setView(centro, z, { animate: true });
}

function fecharPainel() {
  $('#painel').classList.add('oculto');
  $('#painel').classList.remove('expandido');
  $('.central-corpo').classList.remove('com-painel');
  document.body.classList.remove('painel-aberto', 'painel-expandido');
  if (emFormulario()) { removerNovoPonto(); E.atendimentoIniciadoEm = null; }
  E.modo = null;
  E.selecionada = null;
  renderizar();
}
$('#painel-fechar').onclick = fecharPainel;

const htmlCoord = () => (E.novoPonto ? `${E.novoPonto.lat.toFixed(6)}, ${E.novoPonto.lng.toFixed(6)}` : 'busque o endereço no topo ou clique com o botão direito no mapa');
const htmlPrioridades = () => `<div class="prioridades">
  ${Object.entries(PRIORIDADES).map(([k, p]) => `<label class="p-${k}"><input type="radio" name="prioridade" value="${k}" ${k === 'amarelo' ? 'checked' : ''}><span>${p.rotulo}</span></label>`).join('')}
</div>`;
const opcoesNatureza = () => E.naturezas.map((n) => `<option value="${n.id}" data-prioridade="${n.prioridade_padrao}">${esc(n.nome)}</option>`).join('');

function ligarNatureza(f) {
  f.natureza.onchange = () => {
    const p = f.natureza.selectedOptions[0]?.dataset.prioridade;
    if (p) f.querySelector(`[name=prioridade][value=${p}]`).checked = true;
  };
}

// Aviso de precisão do ponto (número exato x aproximado) e link "Conferir no Google Maps"
function htmlAvisoPrecisao() {
  if (!E.novoPonto) return '';
  if (E.novoPonto.exato) return '<div class="aviso-precisao ok">✓ Número da casa encontrado no mapa.</div>';
  if (E.novoPonto.aproximado) return '<div class="aviso-precisao">O número digitado não está no mapa: a gota está na rua. Arraste a gota até o ponto exato ou confira no Google Maps.</div>';
  return '';
}
function ligarConferir(f) {
  const a = f.querySelector('[data-conferir]');
  if (!a) return;
  const atualizar = () => { a.href = linkConferir(); };
  atualizar();
  a.addEventListener('mouseenter', atualizar);
  a.addEventListener('focus', atualizar);
  a.addEventListener('click', atualizar);
}

// ---------- ocorrência rápida: o básico e já despacha
function abrirFormularioRapido() {
  E.modo = 'rapida';
  E.selecionada = null;
  E.atendimentoIniciadoEm = E.atendimentoIniciadoEm || new Date().toISOString();
  E.clientIdForm = novoClientId();
  abrirPainel('Nova ocorrência', `
    <form id="form-ocorrencia" autocomplete="off">
      ${htmlAvisoPrecisao()}
      <label>Endereço<textarea name="endereco" rows="2" required placeholder="Busque no topo ou clique com o botão direito no mapa">${esc(E.novoPonto?.endereco || '')}</textarea></label>
      <div class="ponto-info">📍 <span data-coord>${htmlCoord()}</span> <a class="botao secundario" data-conferir href="#" target="_blank" rel="noopener">Conferir no Google Maps</a></div>
      <label>O que aconteceu<textarea name="descricao" rows="2" required placeholder="ex.: queda de moto, vítima consciente"></textarea></label>
      <div class="linha">
        <label>Natureza <small>(opcional)</small><select name="natureza"><option value="">— não informar —</option>${opcoesNatureza()}</select></label>
        <label>Telefone <small>(opcional)</small><input name="telefone" type="tel" inputmode="tel"></label>
      </div>
      <div class="rotulo-campo">Prioridade</div>
      ${htmlPrioridades()}
      <div class="rotulo-campo">Despachar para</div>
      <div id="escolha-viatura" class="escolha-viatura"></div>
      <button class="botao bloco" type="submit" id="btn-criar-rapida" style="padding:.7rem">Criar e despachar</button>
      <p style="text-align:center;margin:.7rem 0 0"><a href="#" data-completo style="font-size:.85rem">Abrir formulário completo (solicitante, referência, vítimas)</a></p>
    </form>`);
  const f = $('#form-ocorrencia');
  ligarNatureza(f);
  f.endereco.addEventListener('input', () => { f.endereco.dataset.editado = '1'; });
  f.onsubmit = criarOcorrenciaRapida;
  f.querySelector('[data-completo]').onclick = (ev) => { ev.preventDefault(); abrirFormulario(); };
  ligarConferir(f);
  desenharEscolhaViatura();
  if (E.novoPonto) setTimeout(() => centralizarVisivel(E.novoPonto.lat, E.novoPonto.lng), 80);
  setTimeout(() => (E.novoPonto ? f.descricao : campoBusca).focus(), 50);
  renderMapa();
}

function desenharEscolhaViatura() {
  const caixa = $('#escolha-viatura');
  if (!caixa) return;
  const marcada = caixa.querySelector('[name=viatura]:checked')?.value;
  const ponto = E.novoPonto ? { lat: E.novoPonto.lat, lng: E.novoPonto.lng } : null;
  const disponiveis = sugerirViaturas(E.viaturas, ponto, E.bases);
  const fora = E.viaturas.filter((v) => v.situacao === 'fora_de_servico');
  const linha = (valor, titulo, sub, extra = '') => `<label>
    <input type="radio" name="viatura" value="${valor}" ${extra}><span><b>${titulo}</b>${sub ? `<br><small class="suave">${sub}</small>` : ''}</span></label>`;
  let html = disponiveis.map((v) => linha(v.id, esc(v.prefixo) + ` <small>${esc(v.tipo)}</small>`,
    `${ponto ? formatarDistancia(v.distancia_km) + (v.origem?.fonte === 'base' ? ' (da base)' : '') : 'disponível'}${semGuarnicaoNoApp(v) ? ' · ⚠ ninguém da guarnição no app (avise por rádio)' : ''}`)).join('');
  if (fora.length) {
    html += `<div class="suave" style="font-size:.8rem;margin-top:.5rem">Fora de serviço (coloca em serviço e despacha):</div>`
      + fora.map((v) => linha(v.id, esc(v.prefixo) + ` <small>${esc(v.tipo)}</small>`, 'fora de serviço', 'data-fora="1"')).join('');
  }
  html += linha('', 'Só criar — despachar depois', '');
  if (!E.viaturas.length) html = '<p class="suave" style="margin:.3rem 0">Nenhuma viatura cadastrada. ' + (perfil.papel === 'gestor' ? 'Cadastre na aba <b>Viaturas</b> da lateral.' : 'Peça ao gestor.') + '</p>' + linha('', 'Só criar', '', 'checked');
  caixa.innerHTML = html;
  const alvo = (marcada !== undefined && caixa.querySelector(`[name=viatura][value="${marcada}"]`)) || caixa.querySelector('[name=viatura]');
  if (alvo) alvo.checked = true;
  const atualizarBotao = () => {
    const b = $('#btn-criar-rapida');
    if (b) b.textContent = caixa.querySelector('[name=viatura]:checked')?.value ? 'Criar e despachar' : 'Criar ocorrência';
  };
  caixa.onchange = atualizarBotao;
  atualizarBotao();
}

async function criarOcorrenciaRapida(ev) {
  ev.preventDefault();
  const f = ev.target;
  if (!E.novoPonto) { aviso('Marque o local: busque o endereço no topo ou clique com o botão direito no mapa.', 'alerta'); campoBusca.focus(); return; }
  const escolha = f.querySelector('[name=viatura]:checked');
  const viaturaId = escolha?.value || null;
  const botao = f.querySelector('button[type=submit]');
  botao.disabled = true;
  let criada = null;
  try {
    criada = await rpc('criar_ocorrencia', {
      p_endereco: f.endereco.value.trim(),
      p_lat: E.novoPonto.lat,
      p_lng: E.novoPonto.lng,
      p_natureza_id: f.natureza.value || null,
      p_prioridade: f.prioridade.value,
      p_n_vitimas: 1,
      p_descricao: f.descricao.value,
      p_solicitante_telefone: f.telefone.value,
      p_atendimento_iniciado_em: E.atendimentoIniciadoEm,
      p_client_id: E.clientIdForm,
    });
    if (viaturaId) {
      if (escolha.dataset.fora) await rpc('colocar_em_servico', { p_viatura_id: viaturaId, p_client_id: novoClientId() });
      await rpc('despachar', { p_ocorrencia_id: criada.ocorrencia_id, p_viatura_id: viaturaId, p_client_id: novoClientId() });
      aviso(`Ocorrência ${criada.numero} criada e despachada para ${porId(E.viaturas)[viaturaId]?.prefixo}. Aguardando aceite.`, 'ok', 7000);
    } else {
      aviso(`Ocorrência ${criada.numero} criada. Despache pela fila.`, 'ok');
    }
  } catch (e) {
    avisoErro(e);
    if (criada) aviso(`A ocorrência ${criada.numero} foi criada, mas o despacho falhou. Despache pela fila.`, 'alerta', 9000);
  } finally {
    botao.disabled = false;
  }
  if (criada) {
    removerNovoPonto();
    E.atendimentoIniciadoEm = null;
    campoBusca.value = '';
    await recarregar();
    selecionar(criada.ocorrencia_id);
  }
}

// ---------- ocorrência completa
function abrirFormulario() {
  E.modo = 'nova';
  E.selecionada = null;
  E.atendimentoIniciadoEm = E.atendimentoIniciadoEm || new Date().toISOString();
  E.clientIdForm = novoClientId();
  abrirPainel('Nova ocorrência — completa', `
    <form id="form-ocorrencia" autocomplete="off">
      ${htmlAvisoPrecisao()}
      <div class="linha">
        <label>Telefone do solicitante<input name="telefone" type="tel" inputmode="tel"></label>
        <label>Nome do solicitante<input name="nome"></label>
      </div>
      <label>Endereço<textarea name="endereco" rows="2" required placeholder="Busque no topo ou clique com o botão direito no mapa">${esc(E.novoPonto?.endereco || '')}</textarea></label>
      <div class="ponto-info">📍 <span data-coord>${htmlCoord()}</span> <a class="botao secundario" data-conferir href="#" target="_blank" rel="noopener">Conferir no Google Maps</a></div>
      <label>Ponto de referência<input name="referencia"></label>
      <label>Natureza<select name="natureza" required><option value="">Escolha…</option>${opcoesNatureza()}</select></label>
      <div class="rotulo-campo">Prioridade</div>
      ${htmlPrioridades()}
      <div class="linha">
        <label>Nº de vítimas<input name="vitimas" type="number" min="0" value="1"></label>
        <span></span>
      </div>
      <label>Observações / relato<textarea name="descricao" rows="3"></textarea></label>
      <button class="botao bloco" type="submit" style="padding:.7rem">Criar ocorrência</button>
      <p class="suave" style="font-size:.8rem;text-align:center">Atendimento iniciado às ${hora(E.atendimentoIniciadoEm)}. Depois de criar, escolha a viatura no painel.
        <br><a href="#" data-rapida>Voltar ao formulário rápido</a></p>
    </form>`);
  const f = $('#form-ocorrencia');
  ligarNatureza(f);
  f.endereco.addEventListener('input', () => { f.endereco.dataset.editado = '1'; });
  f.onsubmit = criarOcorrencia;
  f.querySelector('[data-rapida]').onclick = (ev) => { ev.preventDefault(); abrirFormularioRapido(); };
  ligarConferir(f);
  if (E.novoPonto) setTimeout(() => centralizarVisivel(E.novoPonto.lat, E.novoPonto.lng), 80);
  setTimeout(() => (E.novoPonto ? f.telefone : campoBusca).focus(), 50);
  renderMapa();
}

async function criarOcorrencia(ev) {
  ev.preventDefault();
  const f = ev.target;
  if (!E.novoPonto) { aviso('Marque o local: busque o endereço no topo ou clique com o botão direito no mapa.', 'alerta'); campoBusca.focus(); return; }
  const botao = f.querySelector('button[type=submit]');
  botao.disabled = true;
  try {
    const r = await rpc('criar_ocorrencia', {
      p_endereco: f.endereco.value.trim(),
      p_lat: E.novoPonto.lat,
      p_lng: E.novoPonto.lng,
      p_natureza_id: f.natureza.value,
      p_prioridade: f.prioridade.value,
      p_n_vitimas: Number(f.vitimas.value || 0),
      p_descricao: f.descricao.value,
      p_solicitante_nome: f.nome.value,
      p_solicitante_telefone: f.telefone.value,
      p_referencia: f.referencia.value,
      p_atendimento_iniciado_em: E.atendimentoIniciadoEm,
      p_client_id: E.clientIdForm, // o mesmo id em caso de clique duplo/reenvio: não duplica
    });
    aviso(`Ocorrência ${r.numero} criada.`, 'ok');
    removerNovoPonto();
    E.atendimentoIniciadoEm = null;
    campoBusca.value = '';
    await recarregar();
    selecionar(r.ocorrencia_id);
  } catch (e) {
    avisoErro(e);
  } finally {
    botao.disabled = false;
  }
}

$('#btn-rapida').onclick = () => { E.atendimentoIniciadoEm = new Date().toISOString(); abrirFormularioRapido(); };
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'F2') { ev.preventDefault(); E.atendimentoIniciadoEm = new Date().toISOString(); abrirFormulario(); }
  if (ev.key === 'F4') { ev.preventDefault(); $('#btn-rapida').click(); }
});

// ------------------------------------------------------------------ detalhe e despacho
async function selecionar(id) {
  if (emFormulario()) removerNovoPonto();
  E.modo = 'detalhe';
  E.selecionada = id;
  E.eventos = [];
  renderizar();
  await carregarEventos();
  const oc = porId(E.ocorrencias)[id];
  if (oc) setTimeout(() => centralizarVisivel(oc.lat, oc.lng, Math.max(mapa.getZoom(), 14)), 80);
  renderDetalhe();
}

function renderDetalhe() {
  const oc = porId(E.ocorrencias)[E.selecionada];
  if (!oc) { fecharPainel(); return; }
  const d = despachoAtivoDe(oc.id);
  const vts = porId(E.viaturas);
  const vt = d && vts[d.viatura_id];
  const acao = proximaAcaoGuarnicao(oc.situacao);
  const pendente = d && !d.aceito_em;
  const seg = pendente ? segundosDesde(d.enviado_em) : 0;
  const prio = PRIORIDADES[oc.prioridade];

  let html = `<div class="cabecalho-oc">
    <div style="min-width:0">
      <div class="natureza">${esc(tituloOc(oc))}</div>
      <div class="chips">${etiquetaSituacao(oc.situacao)}<span class="chip" style="--c:${prio?.cor}">Prioridade ${esc(prio?.rotulo || '')}</span></div>
    </div>
    ${emAndamento(oc.situacao) ? '<button class="botao perigo pequeno" data-acao="cancelar">Cancelar</button>' : ''}
  </div>`;

  // 1) Despachar (ocorrência aberta)
  if (oc.situacao === 'aberta') {
    html += `<div class="secao"><h3>Despachar viatura <span style="text-transform:none;letter-spacing:0;font-weight:500">mais perto primeiro</span></h3>
      <div id="sugestoes-viaturas">${htmlSugestoes(oc)}</div>
      <small class="suave">A lista só sugere: nada é despachado sem você confirmar.</small></div>`;
  }

  // 2) Viatura despachada
  if (d && vt) {
    const t = turnoDe(vt.id);
    html += `<div class="secao"><h3>Viatura ${etiquetaSituacao(vt.situacao, SITUACOES_VIATURA)}</h3>
      <div style="font-size:1.05rem;font-weight:800;margin-bottom:.2rem">🚑 ${esc(vt.prefixo)} <small style="font-weight:600">${esc(vt.tipo)}</small></div>
      ${pendente && seg > LIMITE_ACEITE ? `<div class="alerta-aceite">⚠ Sem aceite há <span class="cronometro" data-desde="${d.enviado_em}">${formatarDuracao(seg)}</span>. Contate por rádio ou redespache.</div>` : ''}
      <div class="suave" style="font-size:.88rem">Despachada às ${hora(d.enviado_em)}${d.aceito_em ? ` · aceita às ${hora(d.aceito_em)}` : ` · <b style="color:var(--amarelo)">aguardando aceite</b> (<span class="cronometro" data-desde="${d.enviado_em}">${formatarDuracao(seg)}</span>)`}</div>
      ${t && t.equipe?.length ? `<div class="suave" style="font-size:.85rem;margin-top:.2rem">👥 ${t.equipe.map((p) => esc(`${p.nome}${p.funcao ? ' (' + p.funcao + ')' : ''}`)).join(', ')}</div>` : ''}
      ${htmlQap(oc, vt)}
      <details style="margin-top:.7rem"><summary class="suave" style="cursor:pointer;font-size:.82rem">Registrar via rádio (se a guarnição não conseguir tocar no app)</summary>
        <div class="acoes-painel" style="margin-top:.5rem">${botoesRadio(acao)}</div></details>
    </div>`;
  }

  // 3) Dados
  html += `<div class="secao"><h3>Dados <a class="botao secundario pequeno" style="text-transform:none;letter-spacing:0" href="/ficha?id=${oc.id}" target="_blank" rel="noopener">Ficha / PDF</a></h3><dl class="dados">
    <dt>Número</dt><dd><b>${esc(oc.numero)}</b></dd>
    <dt>Endereço</dt><dd>${esc(oc.endereco)}${oc.referencia ? `<br><small>Ref.: ${esc(oc.referencia)}</small>` : ''}
      <br><a href="https://www.google.com/maps/search/?api=1&query=${oc.lat},${oc.lng}" target="_blank" rel="noopener" style="font-size:.8rem">ver o ponto no Google Maps</a></dd>
    ${oc.naturezas?.nome && oc.descricao ? `<dt>Relato</dt><dd>${esc(oc.descricao)}</dd>` : ''}
    <dt>Solicitante</dt><dd>${esc(oc.solicitante_nome || '—')} ${oc.solicitante_telefone ? `· <a href="tel:${esc(oc.solicitante_telefone)}">${esc(oc.solicitante_telefone)}</a>` : ''}</dd>
    <dt>Vítimas</dt><dd>${oc.n_vitimas}</dd>
    <dt>Criada</dt><dd>${dataHora(oc.criada_em)} <small>(há <span class="cronometro" data-desde="${oc.criada_em}">${formatarDuracao(segundosDesde(oc.criada_em))}</span>)</small></dd>
    ${oc.desfecho ? `<dt>Desfecho</dt><dd>${esc(DESFECHOS[oc.desfecho]?.rotulo)}${oc.hospitais?.nome ? ' → ' + esc(oc.hospitais.nome) : ''}${oc.observacao_desfecho ? `<br><small>${esc(oc.observacao_desfecho)}</small>` : ''}</dd>` : ''}
    ${oc.motivo_cancelamento ? `<dt>Cancelamento</dt><dd>${esc(oc.motivo_cancelamento)}</dd>` : ''}
  </dl></div>`;

  // 4) Linha do tempo
  html += `<div class="secao"><h3>Linha do tempo</h3><ul class="linha-tempo">${E.eventos.map((ev) => `<li>
      <span class="quando">${hora(ev.em)}</span>${esc(TIPOS_EVENTO[ev.tipo] || ev.tipo)}
      ${ev.viatura_id && vts[ev.viatura_id] ? ` · <b>${esc(vts[ev.viatura_id].prefixo)}</b>` : ''}
      ${ev.motivo ? `<br><small>${esc(ev.motivo)}</small>` : ''}
      ${new Date(ev.recebido_em) - new Date(ev.em) > 60000 ? `<br><span class="atrasado">enviado com atraso (sem internet) — recebido às ${hora(ev.recebido_em)}</span>` : ''}
    </li>`).join('') || '<li>Carregando…</li>'}</ul></div>`;

  abrirPainel(`Ocorrência ${oc.numero}`, html);
  ligarAcoesDetalhe(oc, d);
  if (oc.situacao === 'aberta') calcularRotas(oc);
}

// Posição do aparelho no momento do aceite (QAP) e a distância até o local e até a base
function eventoAceite() {
  return [...E.eventos].reverse().find((e) => e.tipo === 'aceita');
}

function htmlQap(oc, vt) {
  const ev = eventoAceite();
  if (!ev) return '';
  if (ev.lat == null) return `<div class="caixa-qap" style="background:var(--painel-2)">📍 Aceite (QAP) às ${hora(ev.em)} — o aparelho não informou a posição (GPS desligado ou negado).</div>`;
  const base = porId(E.bases)[vt.base_id];
  const dLocal = distanciaKm(ev, oc);
  const dBase = base && base.lat != null ? distanciaKm(ev, base) : null;
  return `<div class="caixa-qap">
    📍 <b>QAP às ${hora(ev.em)}</b>: a ${formatarDistancia(dLocal)} do local${dBase != null ? ` · ${dBase < 0.3 ? 'na base' : 'a ' + formatarDistancia(dBase) + ' da base'}` : ''}
    <button class="botao secundario pequeno" data-ver-qap style="margin-left:.3rem">Ver no mapa</button></div>`;
}

function htmlSugestoes(oc) {
  const lista = sugerirViaturas(E.viaturas, { lat: oc.lat, lng: oc.lng }, E.bases);
  const fora = E.viaturas.filter((v) => v.situacao === 'fora_de_servico');
  const htmlFora = fora.length ? `<div class="suave" style="font-size:.8rem;margin-top:.6rem">Fora de serviço:</div>` + fora.map((v) => `<div class="sugestao-viatura">
      <span class="chip" style="--c:${SITUACOES_VIATURA.fora_de_servico.cor}">${esc(v.prefixo)}</span>
      <div class="info"><small class="suave">${esc(v.tipo)} · fora de serviço</small></div>
      <button class="botao secundario pequeno" data-despachar="${v.id}" data-fora="1">Pôr em serviço e despachar</button></div>`).join('') : '';
  if (!lista.length) {
    return (E.viaturas.length ? '<p class="suave">Nenhuma viatura disponível agora.</p>' : '<p class="suave">Nenhuma viatura cadastrada. Cadastre na aba <b>Viaturas</b> da lateral.</p>') + htmlFora;
  }
  const comRota = lista.map((v) => ({ ...v, rota: E.rotas[`${oc.id}|${v.id}|${v.origem?.lat},${v.origem?.lng}`] }));
  comRota.sort((a, b) => (a.rota?.duracao_s ?? (a.distancia_km ?? 1e9) * 90) - (b.rota?.duracao_s ?? (b.distancia_km ?? 1e9) * 90));
  return comRota.map((v) => `<div class="sugestao-viatura">
      <span class="chip" style="--c:${SITUACOES_VIATURA.disponivel.cor}">${esc(v.prefixo)}</span>
      <div class="info"><div>${esc(v.tipo)} · ${formatarDistancia(v.distancia_km)} ${v.origem?.fonte === 'base' ? '<small class="suave">(da base)</small>' : ''}</div>
        <small class="suave">${v.rota ? `rota ≈ ${formatarDuracao(v.rota.duracao_s)} (${formatarDistancia(v.rota.distancia_m / 1000)})` : (v.origem ? 'calculando rota…' : 'sem posição conhecida')}</small></div>
      <button class="botao azul pequeno" data-despachar="${v.id}">Despachar</button>
    </div>${semGuarnicaoNoApp(v) ? '<div class="suave" style="font-size:.78rem;margin:-.2rem 0 .3rem">⚠ ninguém da guarnição no app: avise por rádio</div>' : ''}`).join('') + htmlFora;
}

// Tempo de rota das 5 mais próximas em linha reta (OSRM). Só melhora a ordem; nunca despacha.
async function calcularRotas(oc) {
  const lista = sugerirViaturas(E.viaturas, { lat: oc.lat, lng: oc.lng }, E.bases).filter((v) => v.origem).slice(0, 5);
  const faltando = lista.filter((v) => !E.rotas[`${oc.id}|${v.id}|${v.origem.lat},${v.origem.lng}`]);
  if (!faltando.length) return;
  await Promise.all(faltando.map(async (v) => {
    const r = await buscarRota(v.origem, { lat: oc.lat, lng: oc.lng });
    E.rotas[`${oc.id}|${v.id}|${v.origem.lat},${v.origem.lng}`] = r || { duracao_s: null, distancia_m: (v.distancia_km || 0) * 1000, falhou: true };
  }));
  const caixa = $('#sugestoes-viaturas');
  if (caixa && E.selecionada === oc.id) { caixa.innerHTML = htmlSugestoes(oc); ligarDespacho(oc); }
}

function botoesRadio(acao) {
  return {
    responder: '<button class="botao secundario pequeno" data-radio="aceitar">Aceite</button><button class="botao secundario pequeno" data-radio="recusar">Recusa</button>',
    no_local: '<button class="botao secundario pequeno" data-radio="no_local">Chegou no local</button>',
    desfecho: '<button class="botao secundario pequeno" data-radio="desfecho">Desfecho</button>',
    no_hospital: '<button class="botao secundario pequeno" data-radio="no_hospital">Chegou no hospital</button>',
    liberada: '<button class="botao secundario pequeno" data-radio="liberada">Liberada</button>',
  }[acao] || '<small class="suave">—</small>';
}

function ligarDespacho(oc) {
  $$('[data-despachar]').forEach((b) => {
    b.onclick = async () => {
      const v = porId(E.viaturas)[b.dataset.despachar];
      const ok = await dialogo({ titulo: `Despachar ${v.prefixo}?`, texto: `${oc.numero} · ${nomeNatureza(oc)} — ${oc.endereco}`, confirmar: 'Despachar' });
      if (!ok) return;
      b.disabled = true;
      try {
        if (b.dataset.fora) await rpc('colocar_em_servico', { p_viatura_id: v.id, p_client_id: novoClientId() });
        await rpc('despachar', { p_ocorrencia_id: oc.id, p_viatura_id: v.id, p_client_id: novoClientId() });
        aviso(`${v.prefixo} despachada para ${oc.numero}.`, 'ok');
        await recarregar();
      } catch (e) { avisoErro(e); b.disabled = false; }
    };
  });
}

function ligarAcoesDetalhe(oc, d) {
  ligarDespacho(oc);
  const bq = $('[data-ver-qap]');
  if (bq) bq.onclick = () => {
    const ev = eventoAceite();
    if (ev && ev.lat != null) mapa.fitBounds([[ev.lat, ev.lng], [oc.lat, oc.lng]], { padding: [80, 80], maxZoom: 17 });
  };
  const btnCancelar = $('[data-acao=cancelar]');
  if (btnCancelar) btnCancelar.onclick = () => cancelarOcorrencia(oc.id);
  $$('[data-radio]').forEach((b) => {
    b.onclick = async () => {
      try {
        const tipo = b.dataset.radio;
        const cid = novoClientId();
        if (tipo === 'aceitar') {
          if (!await dialogo({ titulo: 'Registrar aceite recebido por rádio?' })) return;
          await rpc('responder_despacho', { p_despacho_id: d.id, p_aceitar: true, p_client_id: cid });
        } else if (tipo === 'recusar') {
          const motivo = await dialogo({ titulo: 'Recusa recebida por rádio', opcoes: MOTIVOS_RECUSA, campo: 'Observação', confirmar: 'Registrar recusa' });
          if (!motivo) return;
          await rpc('responder_despacho', { p_despacho_id: d.id, p_aceitar: false, p_motivo: motivo, p_client_id: cid });
        } else if (tipo === 'desfecho') {
          const r = await dialogoDesfecho(oc);
          if (!r) return;
          await rpc('encerrar_ocorrencia', { p_ocorrencia_id: oc.id, p_desfecho: r.desfecho, p_hospital_id: r.hospital || null, p_observacao: r.observacao, p_client_id: cid });
        } else {
          if (!await dialogo({ titulo: `Registrar “${TIPOS_EVENTO[tipo]}” informado por rádio?` })) return;
          await rpc('registrar_evento', { p_ocorrencia_id: oc.id, p_tipo: tipo, p_client_id: cid });
        }
        aviso('Registrado.', 'ok');
        await recarregar();
      } catch (e) { avisoErro(e); }
    };
  });
}

async function cancelarOcorrencia(id) {
  const oc = porId(E.ocorrencias)[id];
  if (!oc) return;
  const d = despachoAtivoDe(id);
  const vt = d && porId(E.viaturas)[d.viatura_id];
  const motivo = await dialogo({
    titulo: `Cancelar ${oc.numero}?`,
    texto: `${nomeNatureza(oc)} — ${oc.endereco}.${vt ? ` A viatura ${vt.prefixo} é liberada e avisada no app.` : ''} A ocorrência não é apagada: fica registrada como cancelada, com o motivo.`,
    opcoes: MOTIVOS_CANCELAMENTO,
    campo: 'Observação (obrigatória se escolher “Outro”)',
    confirmar: 'Cancelar ocorrência',
    perigo: true,
  });
  if (!motivo) return;
  try {
    await rpc('cancelar_ocorrencia', { p_ocorrencia_id: id, p_motivo: motivo, p_client_id: novoClientId() });
    aviso(`Ocorrência ${oc.numero} cancelada${vt ? `; ${vt.prefixo} disponível` : ''}.`, 'ok');
    await recarregar();
  } catch (e) { avisoErro(e); }
}

function dialogoDesfecho(oc) {
  return new Promise((resolver) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo';
    dlg.innerHTML = `<form method="dialog"><h2>Desfecho de ${esc(oc.numero)}</h2>
      <label>Desfecho<select name="desfecho" required><option value="">Escolha…</option>
        ${Object.entries(DESFECHOS).map(([k, v]) => `<option value="${k}">${esc(v.rotulo)}</option>`).join('')}</select></label>
      <label class="oculto" data-hosp>Hospital de destino<select name="hospital"><option value="">Escolha…</option>
        ${E.hospitais.map((h) => `<option value="${h.id}">${esc(h.nome)}</option>`).join('')}</select></label>
      <label>Observação<textarea name="observacao" rows="2"></textarea></label>
      <div class="acoes"><button type="button" class="botao secundario" data-voltar>Voltar</button><button class="botao" type="submit">Registrar</button></div></form>`;
    document.body.appendChild(dlg);
    const f = dlg.querySelector('form');
    let resultado = null;
    f.desfecho.onchange = () => {
      const exige = DESFECHOS[f.desfecho.value]?.exigeHospital;
      dlg.querySelector('[data-hosp]').classList.toggle('oculto', !exige);
      f.hospital.required = Boolean(exige);
    };
    dlg.querySelector('[data-voltar]').onclick = () => dlg.close();
    f.onsubmit = (ev) => {
      ev.preventDefault();
      resultado = { desfecho: f.desfecho.value, hospital: f.hospital.value, observacao: f.observacao.value };
      dlg.close();
    };
    dlg.addEventListener('close', () => { dlg.remove(); resolver(resultado); });
    dlg.showModal();
  });
}

// ------------------------------------------------------------------ cronômetros e alertas
setInterval(() => {
  $$('.cronometro[data-desde]').forEach((el) => { el.textContent = formatarDuracao(segundosDesde(el.dataset.desde)); });
  const agora = Date.now();
  for (const d of E.despachos) {
    if (d.aceito_em || segundosDesde(d.enviado_em) <= LIMITE_ACEITE) continue;
    if (E.alertados[d.id] && agora - E.alertados[d.id] < 30000) continue;
    const primeiro = !E.alertados[d.id];
    E.alertados[d.id] = agora;
    const vt = porId(E.viaturas)[d.viatura_id];
    const oc = porId(E.ocorrencias)[d.ocorrencia_id];
    bipe({ vezes: 2 });
    if (primeiro) {
      aviso(`${vt?.prefixo || 'Viatura'} não aceitou ${oc?.numero || 'a ocorrência'} em ${formatarDuracao(LIMITE_ACEITE)}.`, 'alerta', 9000);
      renderizar();
    }
  }
}, 1000);

// ------------------------------------------------------------------ início
try {
  await carregarCadastros();
  await recarregar();
  const idUrl = new URLSearchParams(location.search).get('ocorrencia');
  if (idUrl) selecionar(idUrl);
} catch (e) {
  avisoErro(e);
}

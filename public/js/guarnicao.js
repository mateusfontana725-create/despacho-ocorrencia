// App da guarnição (tablet/celular da viatura).
// Sem rastreio contínuo: a posição só é lida no momento de cada toque (aceitar, cheguei no local, etc.).
// Sem internet: cada toque vai para a fila com a hora real e é enviado em ordem quando a rede volta.
/* global L */
import {
  exigirLogin, rpc, sair, $, $$, esc, aviso, avisoErro, hora, dialogo, bipe, liberarSom, posicaoAtual, registrarServiceWorker,
} from './supa.js';
import {
  PRIORIDADES, SITUACOES_VIATURA, DESFECHOS, MOTIVOS_RECUSA, MOTIVOS_INDISPONIVEL, MOTIVOS_CANCELAMENTO, proximaSituacao, distanciaKm,
  formatarDistancia, formatarDuracao, novoClientId, linkGoogleMaps, linkWaze,
} from './regras.js';
import { FilaOffline } from './fila.js';
import { criarMapa, iconeOcorrencia, iconeLugar, iconeEu, buscarRota } from './mapa.js';

registrarServiceWorker();
const { sb, usuario, config } = await exigirLogin(['guarnicao', 'gestor']);
$('#btn-sair').onclick = async () => {
  if (fila.tamanho > 0 && !await dialogo({ titulo: 'Há toques ainda não enviados', texto: 'Se sair agora eles continuam guardados neste aparelho e serão enviados quando você entrar de novo.', confirmar: 'Sair mesmo assim' })) return;
  sair();
};

const CHAVE_ESTADO = 'despacho_guarnicao_' + usuario.id;
const FUNCOES = ['Chefe de guarnição', 'Condutor', 'Socorrista', 'Enfermeiro(a)', 'Médico(a)', 'Outro'];

// Estado vindo do servidor (guardado no aparelho para abrir sem internet)
let S = carregarEstadoLocal() || { turno: null, viatura: null, despacho: null, ocorrencia: null, hospitais: [], viaturas: [] };
let chaveTela = '';
let mapaG = null;
let somChamado = null;
let despachoAnterior = S.despacho?.id || null;
const canceladasAqui = new Set(); // ocorrências que esta guarnição mesma cancelou (não avisar como 'cancelada pela central')

function carregarEstadoLocal() {
  try { return JSON.parse(localStorage.getItem(CHAVE_ESTADO) || 'null'); } catch { return null; }
}
function guardarEstadoLocal() {
  try { localStorage.setItem(CHAVE_ESTADO, JSON.stringify(S)); } catch { /* ignora */ }
}

// ------------------------------------------------------------------ fila sem internet
const fila = new FilaOffline({
  chave: 'despacho_fila_' + usuario.id,
  armazenamento: localStorage,
  enviar: (item) => rpc(item.rpc, item.args),
  aoMudar: () => mostrarFila(),
  aoFalhar: (item, e) => { aviso(`Não foi possível registrar “${item.descricao}”: ${e.amigavel || e.message}`, 'erro', 9000); },
});

function mostrarFila() {
  const n = fila.tamanho;
  const caixa = $('#fila-pendente');
  caixa.classList.toggle('oculto', n === 0);
  caixa.textContent = n ? `📶 ${n} toque(s) guardado(s) — serão enviados assim que a internet voltar.` : '';
}

async function enviarFila() {
  if (!fila.tamanho) return;
  const r = await fila.processar();
  if (r.enviados || r.falhas) await carregar();
}

const estadoRede = $('#estado-rede');
function atualizarRede() {
  const on = navigator.onLine;
  estadoRede.textContent = on ? 'online' : 'sem internet';
  estadoRede.classList.toggle('off', !on);
  if (on) enviarFila().catch(() => {});
}
window.addEventListener('online', atualizarRede);
window.addEventListener('offline', atualizarRede);
setInterval(() => enviarFila().catch(() => {}), 15000);

// Aplica os toques ainda não enviados sobre o estado do servidor (o que a guarnição vê é sempre o último toque)
function estadoExibido() {
  const e = structuredClone(S);
  for (const item of fila.itens()) {
    const ef = item.efeito || {};
    if (ef.tipo === 'aceitar' && e.despacho && e.ocorrencia) {
      if (proximaSituacao(e.ocorrencia.situacao, 'aceita')) { e.despacho.aceito_em = item.em; e.ocorrencia.situacao = 'a_caminho'; }
    } else if (ef.tipo === 'recusar' && e.despacho) {
      e.despacho = null; e.ocorrencia = null;
      if (e.viatura) e.viatura.situacao = 'disponivel';
    } else if (ef.tipo === 'evento' && e.ocorrencia) {
      const nova = proximaSituacao(e.ocorrencia.situacao, ef.evento, ef.desfecho);
      if (nova) {
        e.ocorrencia.situacao = nova;
        if (ef.hospital) e.ocorrencia.hospital_id = ef.hospital;
        if (nova === 'encerrada' || nova === 'cancelada') {
          e.despacho = null; e.ocorrencia = null;
          if (e.viatura) e.viatura.situacao = 'disponivel';
        }
      }
    } else if (ef.tipo === 'situacao_viatura' && e.viatura) {
      e.viatura.situacao = ef.situacao; e.viatura.motivo_indisponivel = ef.motivo || null;
    } else if (ef.tipo === 'encerrar_turno') {
      e.turno = null; e.viatura = null;
    }
  }
  return e;
}

/** Um toque: guarda na fila com hora e posição do momento e tenta enviar. */
async function tocar({ rpcNome, args, efeito, descricao, comPosicao = true, esperaGps = 4000, avisarSemGps = false }) {
  liberarSom();
  const em = new Date().toISOString();
  const client_id = novoClientId();
  const pos = comPosicao ? await posicaoAtual(esperaGps) : null;
  if (comPosicao && avisarSemGps && !pos) aviso('GPS indisponível: a central não vai ver sua posição. Ative a localização do aparelho.', 'alerta', 8000);
  const argsFinal = { ...args, p_client_id: client_id };
  if (comPosicao) Object.assign(argsFinal, { p_em: em, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null });
  fila.adicionar({ rpc: rpcNome, args: argsFinal, client_id, em, efeito, descricao });
  render();
  if (!navigator.onLine) aviso('Sem internet: toque guardado, será enviado depois.', 'alerta');
  enviarFila().catch(() => {});
}

// ------------------------------------------------------------------ dados
async function carregar() {
  if (!navigator.onLine) { render(); return; }
  try {
    const [t, h] = await Promise.all([
      sb.from('turnos').select('*, viaturas(*)').is('fim', null).contains('usuarios', [usuario.id]).maybeSingle(),
      S.hospitais?.length ? Promise.resolve({ data: S.hospitais }) : sb.from('hospitais').select('*').eq('ativo', true).order('nome'),
    ]);
    if (t.error) throw t.error;
    S.hospitais = h.data || [];
    S.turno = t.data ? { ...t.data, viaturas: undefined } : null;
    S.viatura = t.data?.viaturas || null;
    S.despacho = null;
    S.ocorrencia = null;
    if (S.viatura) {
      const d = await sb.from('despachos').select('*').eq('viatura_id', S.viatura.id).is('encerrado_em', null).maybeSingle();
      if (d.error) throw d.error;
      S.despacho = d.data;
      if (S.despacho) {
        const o = await sb.from('ocorrencias').select('*, naturezas(nome), hospitais(*)').eq('id', S.despacho.ocorrencia_id).single();
        if (o.error) throw o.error;
        S.ocorrencia = o.data;
      }
    } else {
      const v = await sb.from('viaturas').select('*').eq('ativa', true).order('prefixo');
      S.viaturas = v.data || [];
    }
    verificarMudancas();
    guardarEstadoLocal();
  } catch (e) {
    if (!e.rede && navigator.onLine) avisoErro(e);
  }
  render();
}

// Avisos quando algo muda pelo lado da central
async function verificarMudancas() {
  const atual = S.despacho?.id || null;
  if (atual && atual !== despachoAnterior && !S.despacho.aceito_em) {
    aviso('🚨 NOVO CHAMADO!', 'alerta', 6000);
  }
  if (!atual && despachoAnterior && fila.tamanho === 0) {
    const r = await sb.from('despachos').select('ocorrencia_id, recusado_em, ocorrencias(numero, situacao)').eq('id', despachoAnterior).maybeSingle();
    const oc = r.data?.ocorrencias;
    if (oc && oc.situacao === 'cancelada' && !canceladasAqui.has(r.data.ocorrencia_id)) aviso(`A central CANCELOU a ocorrência ${oc.numero}. Viatura disponível.`, 'alerta', 10000);
  }
  despachoAnterior = atual;
}

let agendado = null;
function agendar() { clearTimeout(agendado); agendado = setTimeout(carregar, 300); }

let canal = null;
function assinarTempoReal() {
  const id = S.viatura?.id;
  if (canal && canal.__viatura === id) return;
  if (canal) sb.removeChannel(canal);
  canal = sb.channel('guarnicao-' + usuario.id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos' }, agendar)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ocorrencias' }, agendar);
  if (id) {
    canal.on('postgres_changes', { event: '*', schema: 'public', table: 'despachos', filter: `viatura_id=eq.${id}` }, agendar)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'viaturas', filter: `id=eq.${id}` }, agendar);
  }
  canal.__viatura = id;
  canal.subscribe();
}
setInterval(() => { if (navigator.onLine && fila.tamanho === 0) carregar(); }, 20000);

// Mantém a tela acesa durante o turno (se o aparelho permitir)
let travaTela = null;
async function manterTelaAcesa(ligar) {
  try {
    if (ligar && !travaTela && 'wakeLock' in navigator) {
      travaTela = await navigator.wakeLock.request('screen');
      travaTela.addEventListener('release', () => { travaTela = null; });
    } else if (!ligar && travaTela) { await travaTela.release(); travaTela = null; }
  } catch { /* não suportado */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { manterTelaAcesa(Boolean(S.turno)); if (navigator.onLine) carregar(); }
});

// ------------------------------------------------------------------ telas
const tela = $('#tela');

function render() {
  const e = estadoExibido();
  $('#titulo-viatura').textContent = e.viatura ? e.viatura.prefixo : 'Guarnição';
  assinarTempoReal();
  manterTelaAcesa(Boolean(e.turno));

  const chave = JSON.stringify([e.turno?.id, e.viatura?.situacao, e.viatura?.motivo_indisponivel, e.despacho?.id, e.despacho?.aceito_em ? 1 : 0,
    e.ocorrencia?.situacao, e.ocorrencia?.hospital_id, e.viaturas?.length, (e.turno?.equipe || []).length]);
  if (chave === chaveTela) return;
  chaveTela = chave;
  pararSomChamado();
  if (mapaG) { mapaG.remove(); mapaG = null; }

  if (!e.turno) return telaAbrirTurno(e);
  if (!e.despacho || !e.ocorrencia) return telaDisponivel(e);
  if (!e.despacho.aceito_em) return telaChamado(e);
  switch (e.ocorrencia.situacao) {
    case 'a_caminho': return telaDeslocamento(e, 'local');
    case 'no_local': return telaDesfecho(e);
    case 'transportando': return telaDeslocamento(e, 'hospital');
    case 'no_hospital': return telaNoHospital(e);
    default: return telaDisponivel(e);
  }
}

function telaAbrirTurno(e) {
  const vts = e.viaturas || [];
  tela.innerHTML = `<div class="cartao">
    <h2>Abrir turno</h2>
    <p class="suave">Escolha a viatura em que você está e informe a equipe a bordo. Se a central já colocou a viatura em serviço, você entra no mesmo turno e passa a receber os chamados dela.</p>
    <form id="form-turno">
      <label>Viatura<select name="viatura" required><option value="">Escolha…</option>
        ${vts.map((v) => `<option value="${v.id}">${esc(v.prefixo)} — ${esc(v.tipo)} (${v.situacao === 'fora_de_servico' ? 'fora de serviço' : 'em serviço: ' + esc(SITUACOES_VIATURA[v.situacao]?.rotulo || v.situacao)})</option>`).join('')}
      </select></label>
      <div class="suave" style="font-size:.85rem;margin-bottom:.3rem">Equipe a bordo</div>
      <div id="equipe"></div>
      <button type="button" class="botao secundario pequeno" id="mais-pessoa">+ pessoa</button>
      <button class="botao verde gigante" type="submit" style="margin-top:1rem">Abrir turno e ficar disponível</button>
    </form>
    ${!navigator.onLine ? '<p class="suave">Sem internet: para abrir o turno é preciso conexão.</p>' : ''}
    ${!vts.length && navigator.onLine ? '<p class="suave">Nenhuma viatura cadastrada. Peça ao gestor.</p>' : ''}
  </div>`;
  const equipe = $('#equipe');
  const linha = () => {
    const div = document.createElement('div');
    div.className = 'equipe-linha';
    div.innerHTML = `<input placeholder="Nome / posto" name="pnome"><select name="pfuncao">${FUNCOES.map((f) => `<option>${f}</option>`).join('')}</select>
      <button type="button" class="botao secundario pequeno" aria-label="Remover">×</button>`;
    div.querySelector('button').onclick = () => div.remove();
    equipe.appendChild(div);
  };
  linha(); linha();
  $('#mais-pessoa').onclick = linha;
  $('#form-turno').onsubmit = async (ev) => {
    ev.preventDefault();
    liberarSom();
    const f = ev.target;
    const botao = f.querySelector('[type=submit]');
    const pessoas = $$('.equipe-linha', equipe).map((d) => ({ nome: d.querySelector('[name=pnome]').value.trim(), funcao: d.querySelector('[name=pfuncao]').value }))
      .filter((p) => p.nome);
    botao.disabled = true;
    try {
      const pos = await posicaoAtual(5000);
      await rpc('abrir_turno', { p_viatura_id: f.viatura.value, p_equipe: pessoas, p_client_id: novoClientId(), p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null });
      aviso('Turno aberto. Viatura disponível.', 'ok');
      await carregar();
    } catch (err) { avisoErro(err); botao.disabled = false; }
  };
}

function telaDisponivel(e) {
  const v = e.viatura;
  const sit = SITUACOES_VIATURA[v.situacao] || { rotulo: v.situacao, cor: '#555' };
  const equipe = e.turno.equipe || [];
  tela.innerHTML = `
    <div class="situacao-grande" style="background:${sit.cor}">${esc(sit.rotulo.toUpperCase())}
      ${v.motivo_indisponivel ? `<div style="font-size:1rem;font-weight:500">${esc(v.motivo_indisponivel)}</div>` : ''}</div>
    <div class="cartao">
      <p>${v.situacao === 'disponivel' ? '🕑 Aguardando chamado. Mantenha esta tela aberta: o chamado toca um alarme.' : 'A central não vai despachar esta viatura enquanto estiver indisponível.'}</p>
      ${equipe.length ? `<p class="suave">👥 ${equipe.map((p) => esc(`${p.nome} (${p.funcao})`)).join(', ')}</p>` : ''}
      <div class="grade-botoes">
        ${v.situacao === 'disponivel'
          ? '<button class="botao secundario" id="btn-indisp">Ficar indisponível</button>'
          : v.situacao === 'indisponivel' ? '<button class="botao verde" id="btn-disp">Ficar disponível</button>' : '<span></span>'}
        <button class="botao secundario" id="btn-fim-turno">Encerrar turno</button>
      </div>
      <p style="margin-top:1rem"><button class="botao secundario pequeno" id="btn-testar-som">🔊 Testar alarme</button></p>
    </div>`;
  const indisp = $('#btn-indisp');
  if (indisp) indisp.onclick = async () => {
    const motivo = await dialogo({ titulo: 'Ficar indisponível', opcoes: MOTIVOS_INDISPONIVEL, campo: 'Observação (opcional)', confirmar: 'Ficar indisponível' });
    if (!motivo) return;
    tocar({ rpcNome: 'definir_situacao_viatura', args: { p_viatura_id: v.id, p_situacao: 'indisponivel', p_motivo: motivo },
      efeito: { tipo: 'situacao_viatura', situacao: 'indisponivel', motivo }, descricao: 'Indisponível', comPosicao: false });
  };
  const disp = $('#btn-disp');
  if (disp) disp.onclick = () => tocar({ rpcNome: 'definir_situacao_viatura', args: { p_viatura_id: v.id, p_situacao: 'disponivel', p_motivo: null },
    efeito: { tipo: 'situacao_viatura', situacao: 'disponivel' }, descricao: 'Disponível', comPosicao: false });
  $('#btn-fim-turno').onclick = async () => {
    if (fila.tamanho) { aviso('Espere os toques guardados serem enviados antes de encerrar o turno.', 'alerta'); return; }
    if (!await dialogo({ titulo: `Encerrar o turno da ${v.prefixo}?`, texto: 'A viatura fica fora de serviço.', confirmar: 'Encerrar turno', perigo: true })) return;
    try {
      await rpc('encerrar_turno', { p_client_id: novoClientId() });
      aviso('Turno encerrado.', 'ok');
      await carregar();
    } catch (err) { avisoErro(err); }
  };
  $('#btn-testar-som').onclick = () => bipe({ vezes: 4 });
}

function blocoDetalhes(oc) {
  return `<div class="cartao detalhes-oc"><dl>
    <dt>Ocorrência</dt><dd>${esc(oc.numero)}</dd>
    <dt>Natureza</dt><dd>${esc(oc.naturezas?.nome || '—')}</dd>
    <dt>Prioridade</dt><dd><span class="prioridade-bolinha" style="background:${PRIORIDADES[oc.prioridade]?.cor}"></span> ${PRIORIDADES[oc.prioridade]?.rotulo}</dd>
    <dt>Endereço</dt><dd>${esc(oc.endereco)}${oc.referencia ? `<br><small>Ref.: ${esc(oc.referencia)}</small>` : ''}</dd>
    <dt>Vítimas</dt><dd>${oc.n_vitimas}</dd>
    ${oc.descricao ? `<dt>Relato</dt><dd>${esc(oc.descricao)}</dd>` : ''}
    <dt>Solicitante</dt><dd>${esc(oc.solicitante_nome || '—')} ${oc.solicitante_telefone ? `· <a href="tel:${esc(oc.solicitante_telefone)}">📞 ${esc(oc.solicitante_telefone)}</a>` : ''}</dd>
  </dl></div>`;
}

function telaChamado(e) {
  const oc = e.ocorrencia;
  tela.innerHTML = `
    <div class="cartao chamado">
      <div class="suave">🚨 NOVO CHAMADO · ${esc(oc.numero)}</div>
      <div class="natureza">${esc(oc.naturezas?.nome || 'Ocorrência')}</div>
      <div><span class="chip" style="--c:${PRIORIDADES[oc.prioridade]?.cor}">Prioridade ${PRIORIDADES[oc.prioridade]?.rotulo}</span>
        <span class="suave" id="distancia"></span></div>
      <div class="endereco">📍 ${esc(oc.endereco)}</div>
      ${oc.referencia ? `<div class="suave">Ref.: ${esc(oc.referencia)}</div>` : ''}
      <div class="suave">Vítimas: ${oc.n_vitimas}${oc.descricao ? ' · ' + esc(oc.descricao) : ''}</div>
    </div>
    <div class="grade-botoes">
      <button class="botao verde gigante" id="btn-aceitar" style="flex-direction:column;gap:0">ACEITAR — QAP<br><small style="font-size:.8rem;font-weight:500">na viatura, saindo</small></button>
      <button class="botao secundario gigante" id="btn-recusar">Recusar</button>
    </div>
    <p class="suave" style="font-size:.85rem;text-align:center">Ao aceitar, a central recebe a hora e a sua posição neste momento.</p>`;
  iniciarSomChamado();
  posicaoAtual(5000).then((p) => {
    const el = $('#distancia');
    if (p && el) el.textContent = ' · ' + formatarDistancia(distanciaKm(p, oc)) + ' em linha reta';
  });
  $('#btn-aceitar').onclick = () => {
    pararSomChamado();
    $('#btn-aceitar').disabled = true;
    $('#btn-aceitar').textContent = 'Pegando posição…';
    tocar({ rpcNome: 'responder_despacho', args: { p_despacho_id: e.despacho.id, p_aceitar: true }, efeito: { tipo: 'aceitar' },
      descricao: 'Aceitar (QAP)', esperaGps: 8000, avisarSemGps: true });
  };
  $('#btn-recusar').onclick = async () => {
    pararSomChamado();
    const motivo = await dialogo({ titulo: 'Recusar chamado', texto: 'A ocorrência volta para a central despachar outra viatura.', opcoes: MOTIVOS_RECUSA, campo: 'Observação', confirmar: 'Recusar', perigo: true });
    if (!motivo) { iniciarSomChamado(); return; }
    tocar({ rpcNome: 'responder_despacho', args: { p_despacho_id: e.despacho.id, p_aceitar: false, p_motivo: motivo }, efeito: { tipo: 'recusar' }, descricao: 'Recusar' });
  };
}

function iniciarSomChamado() {
  pararSomChamado();
  bipe({ vezes: 4 });
  somChamado = setInterval(() => bipe({ vezes: 4 }), 4000);
}
function pararSomChamado() {
  if (somChamado) { clearInterval(somChamado); somChamado = null; }
}

function destinoDe(e, alvo) {
  const oc = e.ocorrencia;
  if (alvo === 'local') return { lat: oc.lat, lng: oc.lng, nome: oc.endereco };
  const h = (e.hospitais || []).find((x) => x.id === oc.hospital_id) || oc.hospitais;
  return h && h.lat != null ? { lat: h.lat, lng: h.lng, nome: h.nome } : null;
}

function telaDeslocamento(e, alvo) {
  const oc = e.ocorrencia;
  const destino = destinoDe(e, alvo);
  const local = alvo === 'local';
  tela.innerHTML = `
    <div class="situacao-grande" style="background:${local ? '#1565c0' : '#00838f'}">${local ? 'A CAMINHO DO LOCAL' : 'TRANSPORTANDO'}
      <div style="font-size:1rem;font-weight:500">${esc(destino?.nome || (local ? oc.endereco : 'Hospital sem coordenada cadastrada'))}</div>
      <div style="font-size:.95rem;font-weight:500" id="info-rota"></div></div>
    <div class="duas-colunas"><div><div class="mapa-guarnicao" id="mapa-g"></div></div><div>
    ${destino ? `<div class="grade-botoes" style="margin-bottom:1rem">
      <a class="botao azul" href="${linkGoogleMaps(destino.lat, destino.lng)}" target="_blank" rel="noopener">Abrir no Google Maps</a>
      <a class="botao azul" href="${linkWaze(destino.lat, destino.lng)}" target="_blank" rel="noopener">Abrir no Waze</a></div>` : ''}
    <button class="botao gigante ${local ? '' : 'verde'}" id="btn-chegada" style="margin-bottom:1rem">${local ? 'CHEGUEI NO LOCAL' : 'CHEGUEI NO HOSPITAL'}</button>
    ${local ? '<button class="botao secundario" id="btn-cancelada" style="width:100%;margin-bottom:1rem">Ocorrência cancelada (avisar a central)</button>' : ''}
    ${blocoDetalhes(oc)}</div></div>`;
  $('#btn-chegada').onclick = async () => {
    if (!await dialogo({ titulo: local ? 'Confirmar chegada no local?' : 'Confirmar chegada no hospital?', confirmar: 'Confirmar' })) return;
    const evento = local ? 'no_local' : 'no_hospital';
    tocar({ rpcNome: 'registrar_evento', args: { p_ocorrencia_id: oc.id, p_tipo: evento }, efeito: { tipo: 'evento', evento }, descricao: local ? 'Cheguei no local' : 'Cheguei no hospital' });
  };
  const bc = $('#btn-cancelada');
  if (bc) bc.onclick = async () => {
    const motivo = await dialogo({ titulo: 'Ocorrência cancelada?', texto: 'Use quando o cancelamento chegar a você no caminho (ex.: o solicitante avisou). A viatura volta a ficar disponível e a central é avisada.',
      opcoes: MOTIVOS_CANCELAMENTO, campo: 'Observação', confirmar: 'Cancelar ocorrência', perigo: true });
    if (!motivo) return;
    canceladasAqui.add(oc.id);
    tocar({ rpcNome: 'cancelar_ocorrencia', args: { p_ocorrencia_id: oc.id, p_motivo: motivo },
      efeito: { tipo: 'evento', evento: 'cancelada' }, descricao: 'Cancelada no deslocamento' });
  };
  if (destino) desenharMapaRota(destino, oc);
}

async function desenharMapaRota(destino, oc) {
  const el = $('#mapa-g');
  if (!el || typeof L === 'undefined') return;
  const m = criarMapa(el, destino, 15);
  mapaG = m;
  const vivo = () => mapaG === m; // a tela pode ter mudado enquanto esperávamos GPS/rota
  L.marker([destino.lat, destino.lng], { icon: destino.lat === oc.lat && destino.lng === oc.lng ? iconeOcorrencia(oc.prioridade, '') : iconeLugar('H', 'hospital') }).addTo(m);
  const eu = await posicaoAtual(5000);
  if (!vivo() || !eu) return;
  L.marker([eu.lat, eu.lng], { icon: iconeEu() }).addTo(m);
  m.fitBounds([[eu.lat, eu.lng], [destino.lat, destino.lng]], { padding: [40, 40], animate: false });
  const rota = navigator.onLine ? await buscarRota(eu, destino) : null;
  if (!vivo()) return;
  if (rota) {
    const linha = L.polyline(rota.coordenadas, { color: '#1565c0', weight: 6, opacity: 0.85 }).addTo(m);
    m.fitBounds(linha.getBounds(), { padding: [30, 30], animate: false });
    const info = $('#info-rota');
    if (info) info.textContent = `${formatarDistancia(rota.distancia_m / 1000)} · ≈ ${formatarDuracao(rota.duracao_s)}`;
  } else {
    L.polyline([[eu.lat, eu.lng], [destino.lat, destino.lng]], { color: '#1565c0', dashArray: '6 8' }).addTo(m);
  }
}

function telaDesfecho(e) {
  const oc = e.ocorrencia;
  const hospitais = [...(e.hospitais || [])]
    .map((h) => ({ ...h, km: distanciaKm(h, oc) }))
    .sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));
  tela.innerHTML = `
    <div class="situacao-grande" style="background:#6a1b9a">NO LOCAL</div>
    <div class="duas-colunas"><div>
    <form class="cartao" id="form-desfecho">
      <h2>Desfecho</h2>
      <div class="lista-desfechos">
        ${Object.entries(DESFECHOS).map(([k, d]) => `<label><input type="radio" name="desfecho" value="${k}" required><span>${esc(d.rotulo)}</span></label>`).join('')}
      </div>
      <label class="oculto" id="campo-hospital">Hospital de destino<select name="hospital"><option value="">Escolha…</option>
        ${hospitais.map((h) => `<option value="${h.id}">${esc(h.nome)}${h.km != null ? ' — ' + formatarDistancia(h.km) : ''}</option>`).join('')}
      </select></label>
      <label>Observação<textarea name="observacao" rows="2"></textarea></label>
      <button class="botao gigante" type="submit">Registrar desfecho</button>
    </form></div><div>
    ${blocoDetalhes(oc)}</div></div>`;
  const f = $('#form-desfecho');
  $$('[name=desfecho]', f).forEach((r) => {
    r.onchange = () => {
      const exige = DESFECHOS[f.desfecho.value]?.exigeHospital;
      $('#campo-hospital').classList.toggle('oculto', !exige);
      f.hospital.required = Boolean(exige);
    };
  });
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const desfecho = f.desfecho.value;
    const hospital = DESFECHOS[desfecho]?.exigeHospital ? f.hospital.value : null;
    const rotulo = DESFECHOS[desfecho].rotulo + (hospital ? ' → ' + (hospitais.find((h) => h.id === hospital)?.nome || '') : '');
    if (!await dialogo({ titulo: 'Confirmar desfecho?', texto: rotulo, confirmar: 'Confirmar' })) return;
    tocar({ rpcNome: 'encerrar_ocorrencia',
      args: { p_ocorrencia_id: oc.id, p_desfecho: desfecho, p_hospital_id: hospital, p_observacao: f.observacao.value },
      efeito: { tipo: 'evento', evento: 'desfecho', desfecho, hospital }, descricao: 'Desfecho: ' + rotulo });
  };
}

function telaNoHospital(e) {
  const oc = e.ocorrencia;
  const h = destinoDe(e, 'hospital');
  tela.innerHTML = `
    <div class="situacao-grande" style="background:#4e342e">NO HOSPITAL
      <div style="font-size:1rem;font-weight:500">${esc(h?.nome || oc.hospitais?.nome || '')}</div></div>
    <p class="suave">Quando entregar o paciente e a viatura estiver liberada, toque abaixo para voltar a ficar disponível.</p>
    <button class="botao verde gigante" id="btn-liberado" style="margin-bottom:1rem">LIBERADO</button>
    ${blocoDetalhes(oc)}`;
  $('#btn-liberado').onclick = async () => {
    if (!await dialogo({ titulo: 'Viatura liberada do hospital?', texto: 'A viatura volta a ficar disponível.', confirmar: 'Liberado' })) return;
    tocar({ rpcNome: 'registrar_evento', args: { p_ocorrencia_id: oc.id, p_tipo: 'liberada' }, efeito: { tipo: 'evento', evento: 'liberada' }, descricao: 'Liberado' });
  };
}

// ------------------------------------------------------------------ início
atualizarRede();
mostrarFila();
render();
await carregar();
enviarFila().catch(() => {});

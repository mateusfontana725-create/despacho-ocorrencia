// Conexão com o Supabase, login e utilidades de tela compartilhadas.
/* global supabase */
import { mensagemErro, ehErroDeRede } from './erros.js';
import { ErroDeRede } from './fila.js';

let _config = null;
let _sb = null;

export async function config() {
  if (_config) return _config;
  try {
    const salvo = localStorage.getItem('despacho_config');
    if (!navigator.onLine && salvo) return (_config = JSON.parse(salvo));
  } catch { /* sem armazenamento */ }
  try {
    const r = await fetch('/api/config');
    const dados = await r.json();
    if (!r.ok) throw new Error(dados.erro || 'Falha ao carregar configuração');
    try { localStorage.setItem('despacho_config', JSON.stringify(dados)); } catch { /* ignora */ }
    return (_config = dados);
  } catch (e) {
    try {
      const salvo = localStorage.getItem('despacho_config');
      if (salvo) return (_config = JSON.parse(salvo));
    } catch { /* ignora */ }
    throw e;
  }
}

export async function cliente() {
  if (_sb) return _sb;
  const c = await config();
  _sb = supabase.createClient(c.supabaseUrl, c.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
    realtime: { params: { eventsPerSecond: 10 } },
  });
  return _sb;
}

/** Garante login e papel. Retorna { sb, usuario, perfil, config }. */
export async function exigirLogin(papeisPermitidos = null) {
  let cfg;
  try {
    cfg = await config();
  } catch (e) {
    mostrarFalhaFatal('Não foi possível carregar a configuração do sistema.', e.message);
    throw e;
  }
  const sb = await cliente();
  const { data } = await sb.auth.getSession();
  const usuario = data.session?.user;
  if (!usuario) {
    location.href = '/?volta=' + encodeURIComponent(location.pathname + location.search);
    throw new Error('sem sessão');
  }
  let perfil = null;
  try {
    const r = await sb.from('usuarios_papeis').select('*').eq('usuario_id', usuario.id).maybeSingle();
    if (r.error) throw r.error;
    perfil = r.data;
    if (perfil) localStorage.setItem('despacho_perfil', JSON.stringify(perfil));
  } catch (e) {
    if (!ehErroDeRede(e)) throw e;
    try { perfil = JSON.parse(localStorage.getItem('despacho_perfil') || 'null'); } catch { perfil = null; }
  }
  if (!perfil || !perfil.ativo) {
    mostrarFalhaFatal('Seu login ainda não tem papel definido.', `Peça ao gestor para liberar o e-mail ${usuario.email}.`, true);
    throw new Error('sem papel');
  }
  if (papeisPermitidos && !papeisPermitidos.includes(perfil.papel)) {
    location.href = paginaDoPapel(perfil.papel);
    throw new Error('papel errado');
  }
  return { sb, usuario, perfil, config: cfg };
}

export function paginaDoPapel(papel) {
  return { guarnicao: '/guarnicao', gestor: '/central', atendente: '/central', despachante: '/central' }[papel] || '/';
}

export async function sair() {
  const sb = await cliente();
  await sb.auth.signOut();
  try { localStorage.removeItem('despacho_perfil'); } catch { /* ignora */ }
  location.href = '/';
}

/** Chama uma RPC. Lança ErroDeRede quando não há conexão (para a fila sem internet). */
export async function rpc(nome, args = {}) {
  const sb = await cliente();
  let resposta;
  try {
    resposta = await sb.rpc(nome, args);
  } catch (e) {
    if (ehErroDeRede(e)) throw new ErroDeRede();
    throw e;
  }
  if (resposta.error) {
    if (ehErroDeRede(resposta.error)) throw new ErroDeRede();
    const erro = new Error(resposta.error.message);
    erro.codigo = (resposta.error.message.match(/E_[A-Z_]+/) || [])[0];
    erro.amigavel = mensagemErro(resposta.error);
    throw erro;
  }
  return resposta.data;
}

// ---------------------------------------------------------------- tela

export function $(sel, raiz = document) { return raiz.querySelector(sel); }
export function $$(sel, raiz = document) { return [...raiz.querySelectorAll(sel)]; }

export function esc(txt) {
  return String(txt ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function aviso(mensagem, tipo = 'info', ms = 4500) {
  let caixa = document.getElementById('avisos');
  if (!caixa) {
    caixa = document.createElement('div');
    caixa.id = 'avisos';
    caixa.setAttribute('role', 'status');
    caixa.setAttribute('aria-live', 'polite');
    document.body.appendChild(caixa);
  }
  const el = document.createElement('div');
  el.className = `aviso aviso-${tipo}`;
  el.textContent = mensagem;
  el.title = 'Toque para fechar';
  el.onclick = () => el.remove();
  caixa.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function avisoErro(e) {
  aviso(e?.amigavel || mensagemErro(e), 'erro', 7000);
}

function mostrarFalhaFatal(titulo, detalhe, comSair = false) {
  document.body.innerHTML = `<main class="falha-fatal"><h1>${esc(titulo)}</h1><p>${esc(detalhe || '')}</p>
    <p><a class="botao" href="/">Voltar ao início</a> ${comSair ? '<button class="botao secundario" id="btn-sair-fatal">Sair</button>' : ''}</p></main>`;
  const b = document.getElementById('btn-sair-fatal');
  if (b) b.onclick = sair;
}

export function hora(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function dataHora(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function segundosDesde(iso) {
  return iso ? (Date.now() - new Date(iso).getTime()) / 1000 : null;
}

/** Caixa de diálogo simples (confirmar / perguntar motivo). Retorna o valor ou null. */
export function dialogo({ titulo, texto = '', campo = null, opcoes = null, confirmar = 'Confirmar', perigo = false }) {
  return new Promise((resolver) => {
    const d = document.createElement('dialog');
    d.className = 'dialogo';
    d.innerHTML = `<form method="dialog">
      <h2>${esc(titulo)}</h2>
      ${texto ? `<p>${esc(texto)}</p>` : ''}
      ${opcoes ? `<label>Motivo<select name="opcao" required><option value="">Escolha…</option>${opcoes.map((o) => `<option>${esc(o)}</option>`).join('')}</select></label>` : ''}
      ${campo ? `<label>${esc(campo)}<textarea name="valor" rows="2" ${opcoes ? '' : 'required'}></textarea></label>` : ''}
      <div class="acoes">
        <button type="button" class="botao secundario" value="cancelar">Voltar</button>
        <button type="submit" class="botao ${perigo ? 'perigo' : ''}" value="ok">${esc(confirmar)}</button>
      </div></form>`;
    document.body.appendChild(d);
    const form = d.querySelector('form');
    d.querySelector('[value=cancelar]').onclick = () => { d.close(); };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const opcao = form.opcao?.value || '';
      const valor = form.valor?.value.trim() || '';
      if (opcoes && !opcao) return;
      if (opcoes && opcao === 'Outro' && !valor) { form.valor?.focus(); return; }
      const resultado = opcoes ? [opcao, valor].filter(Boolean).join(' — ') : (campo ? valor : true);
      d.dataset.resultado = JSON.stringify(resultado);
      d.close();
    };
    d.addEventListener('close', () => {
      const r = d.dataset.resultado ? JSON.parse(d.dataset.resultado) : null;
      d.remove();
      resolver(r);
    });
    d.showModal();
  });
}

/** Bipe sem arquivo de áudio (Web Audio). O navegador só libera som depois de um toque na tela. */
let _audio = null;
export function liberarSom() {
  try {
    _audio = _audio || new (window.AudioContext || window.webkitAudioContext)();
    if (_audio.state === 'suspended') _audio.resume();
  } catch { /* sem áudio */ }
}
export function bipe({ vezes = 3, freq = 880, duracao = 0.18 } = {}) {
  try {
    liberarSom();
    if (!_audio) return;
    for (let i = 0; i < vezes; i++) {
      const o = _audio.createOscillator();
      const g = _audio.createGain();
      o.type = 'square';
      o.frequency.value = i % 2 ? freq * 1.25 : freq;
      g.gain.value = 0.15;
      o.connect(g); g.connect(_audio.destination);
      const t = _audio.currentTime + i * (duracao + 0.08);
      o.start(t); o.stop(t + duracao);
    }
    if (navigator.vibrate) navigator.vibrate([300, 100, 300]);
  } catch { /* ignora */ }
}

/** Posição atual do aparelho (uma leitura só, no momento do toque). Nunca bloqueia: devolve null se demorar. */
export function posicaoAtual(timeoutMs = 6000) {
  return new Promise((resolver) => {
    if (!navigator.geolocation) return resolver(null);
    let feito = false;
    const fim = (v) => { if (!feito) { feito = true; resolver(v); } };
    setTimeout(() => fim(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => fim({ lat: p.coords.latitude, lng: p.coords.longitude, precisao: p.coords.accuracy }),
      () => fim(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 },
    );
  });
}

export function registrarServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

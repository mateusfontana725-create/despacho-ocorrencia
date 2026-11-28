// Módulos de gestão dentro da Central: cadastros, usuários, indicadores, histórico e auditoria.
// Renderiza dentro de um elemento da própria Central (não é outra página).
import { rpc, $, $$, esc, aviso, avisoErro, dataHora, hora } from './supa.js';
import {
  PRIORIDADES, SITUACOES_VIATURA, SITUACOES_OCORRENCIA, DESFECHOS, TIPOS_VIATURA, PAPEIS, TIPOS_EVENTO,
  formatarDuracao, percentil, media,
} from './regras.js';

/**
 * @param {object} op
 * @param {object} op.sb        cliente Supabase
 * @param {object} op.config    configuração do sistema
 * @param {HTMLElement} op.conteudo  onde desenhar
 * @param {() => void} [op.aoMudar]  chamado quando um cadastro muda (a Central recarrega o mapa)
 * @param {(id) => void} [op.aoAbrirOcorrencia]  abre a ocorrência no mapa
 */
export function criarGestao({ sb, config, conteudo, aoMudar = () => {}, aoAbrirOcorrencia = null }) {
let bases = [];
let usuarios = [];

// ------------------------------------------------------------------ cadastros genéricos
const CADASTROS = {
  viaturas: {
    titulo: 'Viatura', tabela: 'viaturas', ordem: 'prefixo', ativo: 'ativa',
    colunas: [
      ['Prefixo', (r) => `<b>${esc(r.prefixo)}</b>`],
      ['Tipo', (r) => esc(r.tipo)],
      ['Base', (r) => esc(bases.find((b) => b.id === r.base_id)?.nome || '—')],
      ['Situação', (r) => `<span class="chip" style="--c:${SITUACOES_VIATURA[r.situacao]?.cor}">${esc(SITUACOES_VIATURA[r.situacao]?.rotulo)}</span>`],
    ],
    campos: () => [
      { nome: 'prefixo', rotulo: 'Prefixo (ex.: USA-01)', obrigatorio: true },
      { nome: 'tipo', rotulo: 'Tipo', tipo: 'select', opcoes: Object.entries(TIPOS_VIATURA) },
      { nome: 'base_id', rotulo: 'Base', tipo: 'select', opcoes: [['', '— sem base —'], ...bases.map((b) => [b.id, b.nome])] },
      { nome: 'ativa', rotulo: 'Ativa', tipo: 'checkbox' },
    ],
    salvar: (v) => rpc('salvar_viatura', { p_id: v.id || null, p_prefixo: v.prefixo, p_tipo: v.tipo, p_base_id: v.base_id || null, p_ativa: v.ativa }),
  },
  bases: {
    titulo: 'Base', tabela: 'bases', ordem: 'nome', ativo: 'ativa',
    colunas: [['Nome', (r) => `<b>${esc(r.nome)}</b>`], ['Endereço', (r) => esc(r.endereco || '—')], ['Coordenada', coordTxt]],
    campos: () => [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true },
      { nome: 'endereco', rotulo: 'Endereço' },
      { nome: 'coord', tipo: 'coord' },
      { nome: 'ativa', rotulo: 'Ativa', tipo: 'checkbox' },
    ],
    salvar: (v) => rpc('salvar_base', { p_id: v.id || null, p_nome: v.nome, p_endereco: v.endereco, p_lat: num(v.lat), p_lng: num(v.lng), p_ativa: v.ativa }),
  },
  hospitais: {
    titulo: 'Hospital', tabela: 'hospitais', ordem: 'nome', ativo: 'ativo',
    colunas: [['Nome', (r) => `<b>${esc(r.nome)}</b>`], ['Endereço', (r) => esc(r.endereco || '—')], ['Telefone', (r) => esc(r.telefone || '—')], ['Coordenada', coordTxt]],
    campos: () => [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true },
      { nome: 'endereco', rotulo: 'Endereço' },
      { nome: 'telefone', rotulo: 'Telefone' },
      { nome: 'coord', tipo: 'coord' },
      { nome: 'ativo', rotulo: 'Ativo', tipo: 'checkbox' },
    ],
    salvar: (v) => rpc('salvar_hospital', { p_id: v.id || null, p_nome: v.nome, p_endereco: v.endereco, p_telefone: v.telefone, p_lat: num(v.lat), p_lng: num(v.lng), p_ativo: v.ativo }),
  },
  naturezas: {
    titulo: 'Natureza', tabela: 'naturezas', ordem: 'nome', ativo: 'ativa',
    colunas: [['Nome', (r) => `<b>${esc(r.nome)}</b>`], ['Prioridade padrão', (r) => `<span class="prioridade-bolinha" style="background:${PRIORIDADES[r.prioridade_padrao]?.cor}"></span> ${PRIORIDADES[r.prioridade_padrao]?.rotulo}`]],
    campos: () => [
      { nome: 'nome', rotulo: 'Nome', obrigatorio: true },
      { nome: 'prioridade_padrao', rotulo: 'Prioridade padrão', tipo: 'select', opcoes: Object.entries(PRIORIDADES).map(([k, p]) => [k, p.rotulo]) },
      { nome: 'ativa', rotulo: 'Ativa', tipo: 'checkbox' },
    ],
    salvar: (v) => rpc('salvar_natureza', { p_id: v.id || null, p_nome: v.nome, p_prioridade_padrao: v.prioridade_padrao, p_ativa: v.ativa }),
  },
};

function num(v) { return v === '' || v == null ? null : Number(String(v).replace(',', '.')); }
function coordTxt(r) { return r.lat != null ? `${Number(r.lat).toFixed(5)}, ${Number(r.lng).toFixed(5)}` : '<span class="suave">sem coordenada</span>'; }

async function abaCadastro(chave) {
  const c = CADASTROS[chave];
  if (chave === 'viaturas') { const b = await sb.from('bases').select('*').order('nome'); bases = b.data || []; }
  const r = await sb.from(c.tabela).select('*').order(c.ordem);
  if (r.error) throw r.error;
  const linhas = r.data;
  conteudo.innerHTML = `<div class="grade-gestao">
    <div class="tabela-rolagem"><table><thead><tr>${c.colunas.map(([t]) => `<th>${t}</th>`).join('')}</tr></thead>
      <tbody>${linhas.map((l) => `<tr class="clicavel ${l[c.ativo] === false ? 'inativo' : ''}" data-id="${l.id}">${c.colunas.map(([, f]) => `<td>${f(l)}</td>`).join('')}</tr>`).join('')
        || `<tr><td colspan="${c.colunas.length}" class="suave">Nenhum registro ainda.</td></tr>`}</tbody></table></div>
    <form class="bloco" id="form-cadastro"></form></div>`;
  const desenharForm = (reg = {}) => {
    const f = $('#form-cadastro');
    const novo = !reg.id;
    f.innerHTML = `<h3>${novo ? 'Nova' : 'Editar'} ${c.titulo.toLowerCase()} ${novo ? '' : '<button type="button" class="botao secundario pequeno" id="btn-novo-reg">+ Nova</button>'}</h3>
      ${c.campos().map((cp) => campoHtml(cp, reg)).join('')}
      <button class="botao" type="submit" style="width:100%">Salvar</button>`;
    const bn = $('#btn-novo-reg');
    if (bn) bn.onclick = () => desenharForm({});
    const bg = $('[data-geocodificar]', f);
    if (bg) bg.onclick = () => geocodificarCampo(f);
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const v = { id: reg.id };
      for (const el of f.elements) if (el.name) v[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
      try {
        await c.salvar(v);
        aviso('Salvo.', 'ok');
        aoMudar();
        abaCadastro(chave);
      } catch (e) { avisoErro(e); }
    };
  };
  $$('tr[data-id]', conteudo).forEach((tr) => { tr.onclick = () => desenharForm(linhas.find((l) => l.id === tr.dataset.id)); });
  desenharForm({});
}

function campoHtml(cp, reg) {
  if (cp.tipo === 'checkbox') {
    const marcado = reg[cp.nome] === undefined ? true : reg[cp.nome];
    return `<label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="${cp.nome}" style="width:auto" ${marcado ? 'checked' : ''}> ${cp.rotulo}</label>`;
  }
  if (cp.tipo === 'select') {
    return `<label>${cp.rotulo}<select name="${cp.nome}">${cp.opcoes.map(([v, t]) => `<option value="${esc(v)}" ${String(reg[cp.nome] ?? '') === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  }
  if (cp.tipo === 'coord') {
    return `<div class="linha"><label>Latitude<input name="lat" value="${reg.lat ?? ''}" inputmode="decimal"></label>
      <label>Longitude<input name="lng" value="${reg.lng ?? ''}" inputmode="decimal"></label></div>
      <p><button type="button" class="botao secundario pequeno" data-geocodificar>📍 Buscar coordenada pelo endereço</button></p>`;
  }
  return `<label>${cp.rotulo}<input name="${cp.nome}" value="${esc(reg[cp.nome] ?? '')}" ${cp.obrigatorio ? 'required' : ''}></label>`;
}

async function geocodificarCampo(f) {
  const q = (f.endereco?.value || f.nome?.value || '').trim();
  if (q.length < 3) { aviso('Preencha o endereço primeiro.', 'alerta'); return; }
  try {
    const r = await fetch('/api/geocodificar?q=' + encodeURIComponent(q));
    const d = await r.json();
    const p = d.resultados?.[0];
    if (!p) { aviso('Endereço não encontrado. Informe a coordenada à mão (Google Maps: clique com o botão direito no local).', 'alerta', 8000); return; }
    f.lat.value = p.lat.toFixed(6);
    f.lng.value = p.lng.toFixed(6);
    aviso('Encontrado: ' + p.rotulo, 'ok', 7000);
  } catch (e) { avisoErro(e); }
}

// ------------------------------------------------------------------ usuários
async function abaUsuarios() {
  const r = await sb.from('usuarios_papeis').select('*').order('nome');
  if (r.error) throw r.error;
  usuarios = r.data;
  const criaLogin = config.criarUsuarioPelaGestao;
  conteudo.innerHTML = `<div class="grade-gestao">
    <div class="tabela-rolagem"><table><thead><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Unidade</th></tr></thead><tbody>
      ${usuarios.map((u) => `<tr class="clicavel ${u.ativo ? '' : 'inativo'}" data-id="${u.usuario_id}"><td><b>${esc(u.nome || '—')}</b></td><td>${esc(u.email || '')}</td><td>${esc(PAPEIS[u.papel])}</td><td>${esc(u.unidade || '')}</td></tr>`).join('')}
    </tbody></table></div>
    <form class="bloco" id="form-usuario"></form></div>`;
  const desenhar = (u = {}) => {
    const f = $('#form-usuario');
    f.innerHTML = `<h3>${u.usuario_id ? 'Editar usuário' : 'Novo usuário'} ${u.usuario_id ? '<button type="button" class="botao secundario pequeno" id="btn-novo-u">+ Novo</button>' : ''}</h3>
      <label>E-mail<input type="email" name="email" value="${esc(u.email || '')}" required ${u.usuario_id ? 'readonly' : ''}></label>
      <label>Nome<input name="nome" value="${esc(u.nome || '')}"></label>
      <label>Papel<select name="papel">${Object.entries(PAPEIS).map(([k, t]) => `<option value="${k}" ${u.papel === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Unidade<input name="unidade" value="${esc(u.unidade || '')}"></label>
      <label style="display:flex;gap:.5rem;align-items:center"><input type="checkbox" name="ativo" style="width:auto" ${u.ativo === false ? '' : 'checked'}> Ativo</label>
      ${!u.usuario_id ? (criaLogin
        ? '<label>Senha inicial (cria o login agora)<input type="text" name="senha" minlength="8" placeholder="mínimo 8 caracteres — deixe vazio se o login já existe"></label>'
        : '<p class="suave" style="font-size:.85rem">Crie antes o login em <b>Supabase → Authentication → Users → Add user</b> (marque “Auto Confirm”), depois salve aqui com o mesmo e-mail. Para criar o login direto por esta tela, configure <code>SUPABASE_SERVICE_ROLE_KEY</code> na Vercel.</p>') : ''}
      <button class="botao" type="submit" style="width:100%">Salvar</button>
      <p class="suave" style="font-size:.8rem">Guarnição: pode ser um login por pessoa ou um login por viatura (ex.: usa01@…). O aparelho escolhe a viatura ao abrir o turno.</p>`;
    const bn = $('#btn-novo-u');
    if (bn) bn.onclick = () => desenhar({});
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const dados = { email: f.email.value.trim(), nome: f.nome.value.trim(), papel: f.papel.value, unidade: f.unidade.value.trim() || null, ativo: f.ativo.checked };
      try {
        if (f.senha && f.senha.value) {
          const { data } = await sb.auth.getSession();
          const r2 = await fetch('/api/usuarios', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
            body: JSON.stringify({ ...dados, senha: f.senha.value }),
          });
          const corpo = await r2.json();
          if (!r2.ok) throw new Error(corpo.codigo || corpo.erro);
          if (!dados.ativo) await rpc('definir_papel', { p_email: dados.email, p_papel: dados.papel, p_nome: dados.nome, p_unidade: dados.unidade, p_ativo: false });
          aoMudar();
          aviso(corpo.ja_existia ? 'Login já existia: papel definido.' : 'Login criado e papel definido.', 'ok');
        } else {
          await rpc('definir_papel', { p_email: dados.email, p_papel: dados.papel, p_nome: dados.nome, p_unidade: dados.unidade, p_ativo: dados.ativo });
          aviso('Papel definido.', 'ok');
        }
        abaUsuarios();
      } catch (e) { avisoErro(e); }
    };
  };
  $$('tr[data-id]', conteudo).forEach((tr) => { tr.onclick = () => desenhar(usuarios.find((u) => u.usuario_id === tr.dataset.id)); });
  desenhar({});
}

// ------------------------------------------------------------------ indicadores
const INDICADORES = [
  ['seg_atendimento', 'Tempo de atendimento', 'formulário aberto → ocorrência criada'],
  ['seg_ate_despacho', 'Tempo até o despacho', 'criada → despachada'],
  ['seg_aceite', 'Tempo de aceite', 'despachada → aceita'],
  ['seg_deslocamento', 'Tempo de deslocamento', 'aceita → no local'],
  ['seg_resposta_total', 'Tempo-resposta total', 'criada → no local'],
  ['seg_no_local', 'Tempo no local', 'no local → saiu / encerrou'],
  ['seg_transporte', 'Transporte', 'saiu do local → no hospital'],
  ['seg_retencao_hospital', 'Retenção no hospital', 'no hospital → liberada'],
  ['seg_ciclo_viatura', 'Ciclo da viatura', 'despachada → liberada / encerrada'],
];

function hojeMenos(dias) {
  const d = new Date(Date.now() - dias * 86400000);
  return d.toISOString().slice(0, 10);
}

async function abaIndicadores() {
  const n = await sb.from('naturezas').select('id, nome').order('nome');
  const v = await sb.from('viaturas').select('id, prefixo').order('prefixo');
  conteudo.innerHTML = `<form class="filtros" id="filtros">
      <label>De<input type="date" name="de" value="${hojeMenos(30)}"></label>
      <label>Até<input type="date" name="ate" value="${hojeMenos(0)}"></label>
      <label>Natureza<select name="natureza"><option value="">Todas</option>${(n.data || []).map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join('')}</select></label>
      <label>Viatura<select name="viatura"><option value="">Todas</option>${(v.data || []).map((x) => `<option value="${x.id}">${esc(x.prefixo)}</option>`).join('')}</select></label>
      <button class="botao">Atualizar</button>
      <button type="button" class="botao secundario" id="btn-csv">Baixar CSV</button>
    </form><div id="resultado-indicadores"><p class="suave">Carregando…</p></div>`;
  const f = $('#filtros');
  let linhas = [];
  const atualizar = async () => {
    const de = new Date(f.de.value + 'T00:00:00').toISOString();
    const ate = new Date(f.ate.value + 'T23:59:59').toISOString();
    let q = sb.from('v_tempos_ocorrencia').select('*').gte('criada_em', de).lte('criada_em', ate).limit(10000);
    if (f.natureza.value) q = q.eq('natureza_id', f.natureza.value);
    if (f.viatura.value) q = q.eq('viatura_id', f.viatura.value);
    const [r, rec] = await Promise.all([
      q,
      sb.from('despachos').select('motivo_recusa, viatura_id').gte('recusado_em', de).lte('recusado_em', ate),
    ]);
    if (r.error) throw r.error;
    linhas = r.data;
    renderIndicadores(linhas, rec.data || []);
  };
  f.onsubmit = (ev) => { ev.preventDefault(); atualizar().catch(avisoErro); };
  $('#btn-csv').onclick = () => baixarCsv(linhas);
  await atualizar();
}

function contar(lista, chave) {
  const m = {};
  for (const x of lista) { const k = chave(x) ?? '—'; m[k] = (m[k] || 0) + 1; }
  return Object.entries(m).sort((a, b) => b[1] - a[1]);
}

function renderIndicadores(linhas, recusas) {
  const encerradas = linhas.filter((l) => l.situacao === 'encerrada');
  const canceladas = linhas.filter((l) => l.situacao === 'cancelada');
  const atrasadas = linhas.filter((l) => l.envio_atrasado);
  const tempos = INDICADORES.map(([k, t, d]) => {
    const vals = linhas.map((l) => l[k]).filter((x) => x != null && x >= 0);
    return `<tr><td><b>${t}</b><br><small class="suave">${d}</small></td><td>${formatarDuracao(media(vals))}</td><td>${formatarDuracao(percentil(vals, 90))}</td><td>${vals.length}</td></tr>`;
  }).join('');
  const porNatureza = Object.values(linhas.reduce((m, l) => {
    const k = l.natureza || '—';
    (m[k] = m[k] || { nome: k, n: 0, resp: [] }).n++;
    if (l.seg_resposta_total != null) m[k].resp.push(l.seg_resposta_total);
    return m;
  }, {})).sort((a, b) => b.n - a.n);
  const porViatura = Object.values(linhas.filter((l) => l.prefixo).reduce((m, l) => {
    (m[l.prefixo] = m[l.prefixo] || { nome: l.prefixo, n: 0, ciclo: [], desl: [] }).n++;
    if (l.seg_ciclo_viatura != null) m[l.prefixo].ciclo.push(l.seg_ciclo_viatura);
    if (l.seg_deslocamento != null) m[l.prefixo].desl.push(l.seg_deslocamento);
    return m;
  }, {})).sort((a, b) => b.n - a.n);
  const porHora = contar(linhas, (l) => String(l.hora_do_dia).padStart(2, '0') + 'h').sort((a, b) => a[0].localeCompare(b[0]));

  $('#resultado-indicadores').innerHTML = `
    <div class="cartoes-numeros">
      <div class="cartao-numero"><div class="valor">${linhas.length}</div><div class="rotulo">ocorrências no período</div></div>
      <div class="cartao-numero"><div class="valor">${encerradas.length}</div><div class="rotulo">encerradas</div></div>
      <div class="cartao-numero"><div class="valor">${canceladas.length}</div><div class="rotulo">canceladas</div></div>
      <div class="cartao-numero"><div class="valor">${recusas.length}</div><div class="rotulo">recusas de despacho</div></div>
      <div class="cartao-numero"><div class="valor">${formatarDuracao(percentil(linhas.map((l) => l.seg_resposta_total), 90))}</div><div class="rotulo">tempo-resposta (P90)</div></div>
      <div class="cartao-numero"><div class="valor">${atrasadas.length}</div><div class="rotulo">com toque enviado atrasado (sem internet)</div></div>
    </div>
    <div class="grade-2">
      <div class="bloco"><h3>Tempos</h3><div class="tabela-rolagem"><table><thead><tr><th>Indicador</th><th>Média</th><th>P90</th><th>Nº</th></tr></thead><tbody>${tempos}</tbody></table></div>
        <small class="suave">Todos os tempos saem dos eventos registrados (nada digitado à mão).</small></div>
      <div>
        <div class="bloco"><h3>Por desfecho</h3><table><tbody>${contar(linhas.filter((l) => l.desfecho), (l) => DESFECHOS[l.desfecho]?.rotulo).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('') || '<tr><td class="suave">—</td></tr>'}</tbody></table></div>
        <div class="bloco"><h3>Recusas por motivo</h3><table><tbody>${contar(recusas, (r) => r.motivo_recusa).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('') || '<tr><td class="suave">Nenhuma recusa</td></tr>'}</tbody></table></div>
      </div>
      <div class="bloco"><h3>Por natureza</h3><div class="tabela-rolagem"><table><thead><tr><th>Natureza</th><th>Nº</th><th>Resposta média</th><th>Resposta P90</th></tr></thead><tbody>
        ${porNatureza.map((x) => `<tr><td>${esc(x.nome)}</td><td>${x.n}</td><td>${formatarDuracao(media(x.resp))}</td><td>${formatarDuracao(percentil(x.resp, 90))}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="bloco"><h3>Por viatura</h3><div class="tabela-rolagem"><table><thead><tr><th>Viatura</th><th>Nº</th><th>Deslocamento médio</th><th>Ciclo médio</th></tr></thead><tbody>
        ${porViatura.map((x) => `<tr><td>${esc(x.nome)}</td><td>${x.n}</td><td>${formatarDuracao(media(x.desl))}</td><td>${formatarDuracao(media(x.ciclo))}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="bloco"><h3>Por horário</h3><table><tbody>${porHora.map(([k, n]) => `<tr><td>${k}</td><td>${n}</td></tr>`).join('') || '<tr><td class="suave">—</td></tr>'}</tbody></table></div>
    </div>`;
}

function baixarCsv(linhas) {
  if (!linhas.length) { aviso('Nada para exportar.'); return; }
  const colunas = ['numero', 'criada_em', 'natureza', 'prioridade', 'situacao', 'desfecho', 'prefixo', 'n_recusas', ...INDICADORES.map(([k]) => k)];
  const linhasCsv = [colunas.join(';'), ...linhas.map((l) => colunas.map((c) => `"${String(l[c] ?? '').replace(/"/g, '""')}"`).join(';'))];
  const blob = new Blob(['﻿' + linhasCsv.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `indicadores-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ------------------------------------------------------------------ histórico de ocorrências
async function abaOcorrencias() {
  conteudo.innerHTML = `<form class="filtros" id="filtro-oc">
      <label>De<input type="date" name="de" value="${hojeMenos(7)}"></label>
      <label>Até<input type="date" name="ate" value="${hojeMenos(0)}"></label>
      <label style="flex:1 1 260px">Número ou endereço<input name="texto" placeholder="ex.: 2026-000123 ou Rua XV"></label>
      <button class="botao">Buscar</button></form><div id="lista-oc"></div>`;
  const f = $('#filtro-oc');
  const buscar = async () => {
    let q = sb.from('ocorrencias').select('id, numero, criada_em, endereco, situacao, desfecho, prioridade, naturezas(nome)')
      .gte('criada_em', new Date(f.de.value + 'T00:00:00').toISOString())
      .lte('criada_em', new Date(f.ate.value + 'T23:59:59').toISOString())
      .order('criada_em', { ascending: false }).limit(500);
    const t = f.texto.value.trim().replace(/[%,()]/g, ' ');
    if (t) q = q.or(`numero.ilike.%${t}%,endereco.ilike.%${t}%`);
    const r = await q;
    if (r.error) throw r.error;
    $('#lista-oc').innerHTML = `<div class="tabela-rolagem"><table><thead><tr><th>Número</th><th>Criada</th><th>Natureza</th><th>Endereço</th><th>Situação</th><th>Desfecho</th><th></th></tr></thead><tbody>
      ${r.data.map((o) => `<tr><td><span class="prioridade-bolinha" style="background:${PRIORIDADES[o.prioridade]?.cor}"></span> <b>${esc(o.numero)}</b></td><td>${dataHora(o.criada_em)}</td>
        <td>${esc(o.naturezas?.nome || '')}</td><td>${esc(o.endereco)}</td>
        <td><span class="chip" style="--c:${SITUACOES_OCORRENCIA[o.situacao]?.cor}">${esc(SITUACOES_OCORRENCIA[o.situacao]?.rotulo)}</span></td>
        <td>${esc(DESFECHOS[o.desfecho]?.rotulo || '')}</td>
        <td style="white-space:nowrap">${aoAbrirOcorrencia ? `<button class="botao secundario pequeno" data-abrir-oc="${o.id}">Ver no mapa</button> ` : ''}<a href="/ficha?id=${o.id}" target="_blank" rel="noopener">Ficha</a></td></tr>`).join('') || '<tr><td colspan="7" class="suave">Nada encontrado.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-abrir-oc]', conteudo).forEach((b) => { b.onclick = () => aoAbrirOcorrencia(b.dataset.abrirOc); });
  };
  f.onsubmit = (ev) => { ev.preventDefault(); buscar().catch(avisoErro); };
  await buscar();
}

// ------------------------------------------------------------------ auditoria
async function abaAuditoria() {
  const [a, e, u, v] = await Promise.all([
    sb.from('auditoria').select('*').order('em', { ascending: false }).limit(200),
    sb.from('eventos_ocorrencia').select('*, ocorrencias(numero)').order('recebido_em', { ascending: false }).limit(300),
    sb.from('usuarios_papeis').select('usuario_id, nome, email'),
    sb.from('viaturas').select('id, prefixo'),
  ]);
  for (const r of [a, e, u, v]) if (r.error) throw r.error;
  const nome = (id) => { const x = (u.data || []).find((y) => y.usuario_id === id); return x ? (x.nome || x.email) : (id ? id.slice(0, 8) : '—'); };
  const pref = (id) => (v.data || []).find((y) => y.id === id)?.prefixo || '';
  conteudo.innerHTML = `
    <div class="bloco"><h3>Eventos de ocorrência e viaturas (últimos 300)</h3>
      <p class="suave" style="font-size:.85rem">“Hora do toque” é a do aparelho; “recebido” é a do servidor. Diferença grande = toque feito sem internet e enviado depois.</p>
      <div class="tabela-rolagem"><table><thead><tr><th>Hora do toque</th><th>Recebido</th><th>Ocorrência</th><th>Evento</th><th>Viatura</th><th>Quem</th><th>Motivo</th></tr></thead><tbody>
      ${e.data.map((x) => `<tr><td>${dataHora(x.em)}</td><td>${hora(x.recebido_em)}${new Date(x.recebido_em) - new Date(x.em) > 60000 ? ' <span class="atrasado">atrasado</span>' : ''}</td>
        <td>${esc(x.ocorrencias?.numero || '')}</td><td>${esc(TIPOS_EVENTO[x.tipo] || x.tipo)}</td><td>${esc(pref(x.viatura_id))}</td><td>${esc(nome(x.usuario_id))}</td><td>${esc(x.motivo || '')}</td></tr>`).join('')}
      </tbody></table></div></div>
    <div class="bloco"><h3>Alterações de cadastro (últimas 200)</h3><div class="tabela-rolagem"><table><thead><tr><th>Quando</th><th>Quem</th><th>Tabela</th><th>Ação</th><th>Dados</th></tr></thead><tbody>
      ${a.data.map((x) => `<tr><td>${dataHora(x.em)}</td><td>${esc(nome(x.usuario_id))}</td><td>${esc(x.tabela)}</td><td>${esc(x.acao)}</td><td><small>${esc(JSON.stringify(x.dados))}</small></td></tr>`).join('')}
      </tbody></table></div></div>`;
}

// ------------------------------------------------------------------ abas
const ABAS = {
  viaturas: () => abaCadastro('viaturas'),
  bases: () => abaCadastro('bases'),
  hospitais: () => abaCadastro('hospitais'),
  naturezas: () => abaCadastro('naturezas'),
  usuarios: abaUsuarios,
  indicadores: abaIndicadores,
  ocorrencias: abaOcorrencias,
  auditoria: abaAuditoria,
};

async function abrir(nome) {
  conteudo.innerHTML = '<p class="suave">Carregando…</p>';
  try { await ABAS[nome](); } catch (e) { avisoErro(e); conteudo.innerHTML = `<p class="suave">Erro ao carregar: ${esc(e.message)}</p>`; }
}

return { abrir, abas: Object.keys(ABAS) };
}

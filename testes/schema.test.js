// Teste do schema num Postgres real (PGlite), com o "auth" do Supabase simulado.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { proximaSituacao } from '../public/js/regras.js';

const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

const U = {
  gestor: '00000000-0000-0000-0000-000000000001',
  atendente: '00000000-0000-0000-0000-000000000002',
  guarnicao1: '00000000-0000-0000-0000-000000000003',
  guarnicao2: '00000000-0000-0000-0000-000000000004',
  semPapel: '00000000-0000-0000-0000-000000000005',
};

let db;
let seq = 0;
const cid = () => `teste-client-${++seq}-${Date.now()}`;

// Simulação mínima do que o Supabase já traz pronto
const AUTH_FALSO = `
  create schema if not exists auth;
  create table if not exists auth.users (id uuid primary key, email text unique);
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  end $$;
  grant usage on schema public to anon, authenticated;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

async function como(usuario, sql, params = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${usuario || ''}', false);`);
  await db.exec(usuario ? 'set role authenticated' : 'set role anon');
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
  }
}

async function rpc(usuario, sql, params = []) {
  const r = await como(usuario, sql, params);
  return r.rows[0] ? Object.values(r.rows[0])[0] : null;
}

async function erroDe(promessa) {
  try { await promessa; } catch (e) { return e.message; }
  return null;
}

const ids = {};

before(async () => {
  db = new PGlite();
  await db.exec(AUTH_FALSO);
  for (const [nome, id] of Object.entries(U)) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${nome}@teste.br`]);
  }
  await db.exec(schema);
  await db.exec(schema); // idempotente: rodar duas vezes não pode quebrar
  // Primeiro gestor: direto pelo SQL Editor (como no README)
  await db.query(`insert into public.usuarios_papeis (usuario_id, nome, email, papel) values ($1, 'Gestor', 'gestor@teste.br', 'gestor')`, [U.gestor]);
});

test('naturezas iniciais e schema idempotente', async () => {
  const r = await db.query('select count(*)::int as n from public.naturezas');
  assert.ok(r.rows[0].n >= 10);
});

test('gestão: papéis e cadastros', async () => {
  await rpc(U.gestor, `select public.definir_papel('atendente@teste.br', 'atendente', 'Atendente')`);
  await rpc(U.gestor, `select public.definir_papel('guarnicao1@teste.br', 'guarnicao', 'Guarnição 1')`);
  await rpc(U.gestor, `select public.definir_papel('guarnicao2@teste.br', 'guarnicao', 'Guarnição 2')`);
  assert.match(await erroDe(rpc(U.gestor, `select public.definir_papel('naoexiste@teste.br', 'atendente')`)), /E_USUARIO_NAO_ENCONTRADO/);
  assert.match(await erroDe(rpc(U.atendente, `select public.salvar_base(null, 'Base X')`)), /E_SEM_PERMISSAO/);

  ids.base = await rpc(U.gestor, `select public.salvar_base(null, 'Base Central', 'Rua A, 1', -25.43, -49.27)`);
  ids.hospital = await rpc(U.gestor, `select public.salvar_hospital(null, 'Hospital do Trabalhador', 'Av. República Argentina', '41 0000-0000', -25.47, -49.29)`);
  ids.v1 = await rpc(U.gestor, `select public.salvar_viatura(null, 'usa-01', 'USA', $1)`, [ids.base]);
  ids.v2 = await rpc(U.gestor, `select public.salvar_viatura(null, 'USB-03', 'USB', $1)`, [ids.base]);
  assert.match(await erroDe(rpc(U.gestor, `select public.salvar_viatura(null, 'USA-01', 'USA')`)), /E_PREFIXO_DUPLICADO/);
  const v = await como(U.atendente, 'select prefixo from public.viaturas order by prefixo');
  assert.deepEqual(v.rows.map((r) => r.prefixo), ['USA-01', 'USB-03']);
  const nat = await db.query(`select id from public.naturezas where nome = 'Queda'`);
  ids.natureza = nat.rows[0].id;
  const aud = await como(U.gestor, 'select count(*)::int as n from public.auditoria');
  assert.ok(aud.rows[0].n >= 7);
  const audAtendente = await como(U.atendente, 'select count(*)::int as n from public.auditoria');
  assert.equal(audAtendente.rows[0].n, 0);
});

test('sem papel não vê nada e não escreve', async () => {
  const r = await como(U.semPapel, 'select count(*)::int as n from public.viaturas');
  assert.equal(r.rows[0].n, 0);
  assert.match(await erroDe(rpc(U.semPapel, `select public.criar_ocorrencia('Rua', -25, -49, $1, null, 1, null, null, null, null, null, $2)`, [ids.natureza, cid()])), /E_SEM_PERMISSAO/);
});

test('anônimo não executa RPC e ninguém escreve direto na tabela', async () => {
  const e1 = await erroDe(como(null, `select public.criar_ocorrencia('Rua', -25, -49, $1, null, 1, null, null, null, null, null, $2)`, [ids.natureza, cid()]));
  assert.match(e1, /permission denied/);
  const e2 = await erroDe(como(U.atendente, `insert into public.ocorrencias (numero, ano, sequencia, endereco, lat, lng, prioridade) values ('x', 2026, 1, 'r', 0, 0, 'verde')`));
  assert.match(e2, /permission denied/);
  const e3 = await erroDe(como(U.gestor, `update public.viaturas set situacao = 'disponivel'`));
  assert.match(e3, /permission denied/);
});

test('turno: guarnição abre e viatura fica disponível', async () => {
  await rpc(U.guarnicao1, `select public.abrir_turno($1, '[{"nome":"Sd. Silva","funcao":"Condutor"}]', $2, -25.44, -49.28)`, [ids.v1, cid()]);
  await rpc(U.guarnicao2, `select public.abrir_turno($1, '[]', $2)`, [ids.v2, cid()]);
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.abrir_turno($1, '[]', $2)`, [ids.v2, cid()])), /E_JA_EM_OUTRO_TURNO/);
  assert.match(await erroDe(rpc(U.atendente, `select public.abrir_turno($1, '[]', $2)`, [ids.v1, cid()])), /E_SEM_PERMISSAO/);
  const v = await db.query('select situacao, ultima_lat from public.viaturas where id = $1', [ids.v1]);
  assert.equal(v.rows[0].situacao, 'disponivel');
  assert.equal(v.rows[0].ultima_lat, -25.44);
});

test('fluxo completo: criar, despachar, recusar, redespachar, aceitar, local, hospital, liberar', async () => {
  const cidCriar = cid();
  const criada = await rpc(U.atendente,
    `select public.criar_ocorrencia('Rua das Flores, 100', -25.43, -49.27, $1, null, 2, 'Idoso caiu', 'Maria', '41999990000', 'Perto da praça', now() - interval '90 seconds', $2)`,
    [ids.natureza, cidCriar]);
  assert.equal(criada.ok, true);
  assert.match(criada.numero, /^\d{4}-000001$/);
  ids.oc = criada.ocorrencia_id;

  // mesmo toque reenviado não duplica
  const dup = await rpc(U.atendente,
    `select public.criar_ocorrencia('Rua das Flores, 100', -25.43, -49.27, $1, null, 2, null, null, null, null, null, $2)`,
    [ids.natureza, cidCriar]);
  assert.equal(dup.duplicado, true);
  assert.equal(dup.ocorrencia_id, ids.oc);
  assert.equal((await db.query('select count(*)::int n from public.ocorrencias')).rows[0].n, 1);

  const oc = await db.query('select prioridade, situacao from public.ocorrencias where id = $1', [ids.oc]);
  assert.equal(oc.rows[0].prioridade, 'amarelo'); // veio da natureza
  assert.equal(oc.rows[0].situacao, 'aberta');

  // despacho
  const d1 = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [ids.oc, ids.v1, cid()]);
  assert.match(await erroDe(rpc(U.atendente, 'select public.despachar($1, $2, $3)', [ids.oc, ids.v2, cid()])), /E_OCORRENCIA_JA_DESPACHADA/);

  // só a guarnição da viatura vê a ocorrência
  assert.equal((await como(U.guarnicao1, 'select count(*)::int n from public.ocorrencias')).rows[0].n, 1);
  assert.equal((await como(U.guarnicao2, 'select count(*)::int n from public.ocorrencias')).rows[0].n, 0);
  assert.match(await erroDe(rpc(U.guarnicao2, 'select public.responder_despacho($1, true, null, $2)', [d1.despacho_id, cid()])), /E_VIATURA_NAO_E_SUA/);

  // recusa
  assert.match(await erroDe(rpc(U.guarnicao1, 'select public.responder_despacho($1, false, null, $2)', [d1.despacho_id, cid()])), /E_MOTIVO_OBRIGATORIO/);
  await rpc(U.guarnicao1, `select public.responder_despacho($1, false, 'Problema mecânico', $2)`, [d1.despacho_id, cid()]);
  assert.equal((await db.query('select situacao from public.ocorrencias where id = $1', [ids.oc])).rows[0].situacao, 'aberta');
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'disponivel');

  // redespacho e aceite
  const d2 = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [ids.oc, ids.v1, cid()]);
  await rpc(U.guarnicao1, 'select public.responder_despacho($1, true, null, $2, now(), -25.44, -49.28)', [d2.despacho_id, cid()]);
  assert.equal((await db.query('select situacao from public.ocorrencias where id = $1', [ids.oc])).rows[0].situacao, 'a_caminho');

  // passagem proibida
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.registrar_evento($1, 'no_hospital', $2)`, [ids.oc, cid()])), /E_PASSAGEM_NAO_PERMITIDA/);
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.encerrar_ocorrencia($1, 'obito', null, null, $2)`, [ids.oc, cid()])), /E_PASSAGEM_NAO_PERMITIDA/);

  // cheguei no local — reenviado duas vezes (fila sem internet), grava uma vez com a hora do toque
  const cidLocal = cid();
  const horaToque = new Date(Date.now() - 30_000).toISOString();
  await rpc(U.guarnicao1, `select public.registrar_evento($1, 'no_local', $2, $3, -25.43, -49.27)`, [ids.oc, cidLocal, horaToque]);
  const rep = await rpc(U.guarnicao1, `select public.registrar_evento($1, 'no_local', $2, $3, -25.43, -49.27)`, [ids.oc, cidLocal, horaToque]);
  assert.equal(rep.duplicado, true);
  const evLocal = await db.query(`select em from public.eventos_ocorrencia where ocorrencia_id = $1 and tipo = 'no_local'`, [ids.oc]);
  assert.equal(evLocal.rows.length, 1);
  assert.equal(new Date(evLocal.rows[0].em).toISOString(), horaToque);

  // desfecho com hospital
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.encerrar_ocorrencia($1, 'encaminhado_hospital', null, null, $2)`, [ids.oc, cid()])), /E_HOSPITAL_OBRIGATORIO/);
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.encerrar_ocorrencia($1, 'inventado', null, null, $2)`, [ids.oc, cid()])), /E_DESFECHO_INVALIDO/);
  await rpc(U.guarnicao1, `select public.encerrar_ocorrencia($1, 'encaminhado_hospital', $2, 'Suspeita de fratura', $3)`, [ids.oc, ids.hospital, cid()]);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'transportando');
  await rpc(U.guarnicao1, `select public.registrar_evento($1, 'no_hospital', $2, null, -25.47, -49.29)`, [ids.oc, cid()]);
  await rpc(U.guarnicao1, `select public.registrar_evento($1, 'liberada', $2)`, [ids.oc, cid()]);

  const fim = await db.query('select situacao, desfecho, hospital_id, encerrada_em from public.ocorrencias where id = $1', [ids.oc]);
  assert.equal(fim.rows[0].situacao, 'encerrada');
  assert.equal(fim.rows[0].desfecho, 'encaminhado_hospital');
  assert.equal(fim.rows[0].hospital_id, ids.hospital);
  assert.ok(fim.rows[0].encerrada_em);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'disponivel');

  const tipos = (await db.query('select tipo from public.eventos_ocorrencia where ocorrencia_id = $1 order by id', [ids.oc])).rows.map((r) => r.tipo);
  assert.deepEqual(tipos, ['criada', 'despachada', 'recusada', 'despachada', 'aceita', 'no_local', 'saiu_do_local', 'no_hospital', 'liberada']);

  // tempos calculados pelos eventos
  const t = (await como(U.atendente, 'select * from public.v_tempos_ocorrencia where ocorrencia_id = $1', [ids.oc])).rows[0];
  assert.ok(t.seg_atendimento >= 89, `seg_atendimento=${t.seg_atendimento}`);
  assert.ok(t.seg_resposta_total != null);
  assert.equal(Number(t.n_recusas), 1);
  assert.equal(t.prefixo, 'USA-01');
  // guarnição 2 não vê os tempos dessa ocorrência
  assert.equal((await como(U.guarnicao2, 'select count(*)::int n from public.v_tempos_ocorrencia')).rows[0].n, 0);
});

test('desfecho sem hospital encerra no local e libera a viatura', async () => {
  const c = await rpc(U.atendente, `select public.criar_ocorrencia('Av. Sete, 7', -25.40, -49.25, $1, 'vermelho', 1, null, null, null, null, null, $2)`, [ids.natureza, cid()]);
  const d = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c.ocorrencia_id, ids.v2, cid()]);
  await rpc(U.guarnicao2, 'select public.responder_despacho($1, true, null, $2)', [d.despacho_id, cid()]);
  await rpc(U.guarnicao2, `select public.registrar_evento($1, 'no_local', $2)`, [c.ocorrencia_id, cid()]);
  await rpc(U.guarnicao2, `select public.encerrar_ocorrencia($1, 'atendido_no_local', null, 'Orientado', $2)`, [c.ocorrencia_id, cid()]);
  const o = await db.query('select situacao, numero, prioridade from public.ocorrencias where id = $1', [c.ocorrencia_id]);
  assert.equal(o.rows[0].situacao, 'encerrada');
  assert.equal(o.rows[0].prioridade, 'vermelho');
  assert.match(o.rows[0].numero, /-000002$/);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v2])).rows[0].situacao, 'disponivel');
});

test('central cancela; registro via rádio pela central; viatura indisponível', async () => {
  const c = await rpc(U.atendente, `select public.criar_ocorrencia('Rua C, 3', -25.41, -49.26, $1, null, 1, null, null, null, null, null, $2)`, [ids.natureza, cid()]);
  const d = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c.ocorrencia_id, ids.v1, cid()]);
  // central registra o aceite recebido por rádio
  await rpc(U.atendente, 'select public.responder_despacho($1, true, null, $2)', [d.despacho_id, cid()]);
  assert.match(await erroDe(rpc(U.atendente, `select public.cancelar_ocorrencia($1, '', $2)`, [c.ocorrencia_id, cid()])), /E_MOTIVO_OBRIGATORIO/);
  await rpc(U.atendente, `select public.cancelar_ocorrencia($1, 'Solicitante desistiu', $2)`, [c.ocorrencia_id, cid()]);
  const o = await db.query('select situacao, motivo_cancelamento from public.ocorrencias where id = $1', [c.ocorrencia_id]);
  assert.equal(o.rows[0].situacao, 'cancelada');
  assert.equal(o.rows[0].motivo_cancelamento, 'Solicitante desistiu');
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'disponivel');
  // nada é apagado
  assert.equal((await db.query('select count(*)::int n from public.ocorrencias')).rows[0].n, 3);

  // indisponível exige motivo e bloqueia despacho
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.definir_situacao_viatura($1, 'indisponivel', null, $2)`, [ids.v1, cid()])), /E_MOTIVO_OBRIGATORIO/);
  await rpc(U.guarnicao1, `select public.definir_situacao_viatura($1, 'indisponivel', 'Abastecimento', $2)`, [ids.v1, cid()]);
  const c2 = await rpc(U.atendente, `select public.criar_ocorrencia('Rua D, 4', -25.41, -49.26, $1, null, 1, null, null, null, null, null, $2)`, [ids.natureza, cid()]);
  assert.match(await erroDe(rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c2.ocorrencia_id, ids.v1, cid()])), /E_VIATURA_INDISPONIVEL/);
  await rpc(U.guarnicao1, `select public.definir_situacao_viatura($1, 'disponivel', null, $2)`, [ids.v1, cid()]);

  // encerrar turno com viatura em ocorrência é bloqueado
  const d2 = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c2.ocorrencia_id, ids.v1, cid()]);
  assert.ok(d2.despacho_id);
  assert.match(await erroDe(rpc(U.guarnicao1, 'select public.encerrar_turno($1)', [cid()])), /E_VIATURA_EM_OCORRENCIA/);
  await rpc(U.guarnicao1, `select public.responder_despacho($1, false, 'Outro', $2)`, [d2.despacho_id, cid()]);
  await rpc(U.guarnicao1, 'select public.encerrar_turno($1)', [cid()]);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'fora_de_servico');
  // fora de serviço não pode ser despachada
  assert.match(await erroDe(rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c2.ocorrencia_id, ids.v1, cid()])), /E_VIATURA_INDISPONIVEL/);
});

test('máquina de situações do banco é igual à do front (regras.js)', async () => {
  const situacoes = ['aberta', 'despachada', 'a_caminho', 'no_local', 'transportando', 'no_hospital', 'encerrada', 'cancelada'];
  const eventos = ['despachada', 'aceita', 'recusada', 'no_local', 'no_hospital', 'liberada', 'cancelada'];
  const desfechos = ['encaminhado_hospital', 'recusou_atendimento', 'atendido_no_local', 'obito', 'sem_vitima_no_local', 'trote', 'cancelado', 'xyz'];
  for (const s of situacoes) {
    for (const e of eventos) {
      const r = await db.query('select public.proxima_situacao($1, $2) as n', [s, e]);
      assert.equal(r.rows[0].n, proximaSituacao(s, e), `${s} + ${e}`);
    }
    for (const d of desfechos) {
      const r = await db.query(`select public.proxima_situacao($1, 'desfecho', $2) as n`, [s, d]);
      assert.equal(r.rows[0].n, proximaSituacao(s, 'desfecho', d), `${s} + desfecho ${d}`);
    }
  }
});

test('ocorrência rápida: sem natureza, prioridade padrão amarela', async () => {
  const c = await rpc(U.atendente, `select public.criar_ocorrencia(p_endereco => 'Rua Rápida, 1', p_lat => -25.4, p_lng => -49.2, p_descricao => 'Queda de moto', p_client_id => $1)`, [cid()]);
  const o = await db.query('select prioridade, natureza_id, descricao from public.ocorrencias where id = $1', [c.ocorrencia_id]);
  assert.equal(o.rows[0].prioridade, 'amarelo');
  assert.equal(o.rows[0].natureza_id, null);
  assert.equal(o.rows[0].descricao, 'Queda de moto');
  assert.match(await erroDe(rpc(U.atendente, `select public.criar_ocorrencia(p_endereco => 'R', p_lat => 0, p_lng => 0, p_natureza_id => '00000000-0000-0000-0000-00000000ffff', p_client_id => $1)`, [cid()])), /E_NATUREZA_INVALIDA/);
  ids.ocRapida = c.ocorrencia_id;
});

test('central coloca em serviço, despacha, guarnição entra no turno e aceita; central retira de serviço', async () => {
  // v1 está fora de serviço (turno encerrado no teste anterior)
  assert.match(await erroDe(rpc(U.guarnicao1, 'select public.colocar_em_servico($1, $2)', [ids.v1, cid()])), /E_SEM_PERMISSAO/);
  await rpc(U.atendente, 'select public.colocar_em_servico($1, $2)', [ids.v1, cid()]);
  assert.match(await erroDe(rpc(U.atendente, 'select public.colocar_em_servico($1, $2)', [ids.v1, cid()])), /E_VIATURA_JA_EM_SERVICO/);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'disponivel');

  const d = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [ids.ocRapida, ids.v1, cid()]);
  // ninguém no turno ainda: a guarnição entra depois e já vê o chamado
  await rpc(U.guarnicao1, `select public.abrir_turno($1, '[]', $2)`, [ids.v1, cid()]);
  assert.equal((await como(U.guarnicao1, 'select count(*)::int n from public.ocorrencias where id = $1', [ids.ocRapida])).rows[0].n, 1);
  await rpc(U.guarnicao1, 'select public.responder_despacho($1, true, null, $2, now(), -25.41, -49.21)', [d.despacho_id, cid()]);
  const v = await db.query('select ultima_lat from public.viaturas where id = $1', [ids.v1]);
  assert.equal(v.rows[0].ultima_lat, -25.41); // posição do aceite (QAP) fica visível para a central

  assert.match(await erroDe(rpc(U.atendente, 'select public.retirar_de_servico($1, null, $2)', [ids.v1, cid()])), /E_VIATURA_EM_OCORRENCIA/);
  await rpc(U.atendente, `select public.cancelar_ocorrencia($1, 'teste', $2)`, [ids.ocRapida, cid()]);
  await rpc(U.atendente, `select public.retirar_de_servico($1, 'Fim do expediente', $2)`, [ids.v1, cid()]);
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v1])).rows[0].situacao, 'fora_de_servico');
  assert.equal((await db.query('select count(*)::int n from public.turnos where viatura_id = $1 and fim is null', [ids.v1])).rows[0].n, 0);
});

test('atualização: banco com o schema antigo recebe o schema novo sem erro', async () => {
  const antigo = readFileSync(new URL('./fixtures/schema-v1.sql', import.meta.url), 'utf8');
  const outro = new PGlite();
  await outro.exec(AUTH_FALSO);
  await outro.exec(antigo);
  await outro.exec(schema);
  const r = await outro.query(`select count(*)::int n from pg_proc where proname = 'criar_ocorrencia'`);
  assert.equal(r.rows[0].n, 1);
  await outro.close();
});

test('cancelamento: guarnição a caminho cancela a própria; outra guarnição não; central sempre', async () => {
  // v2 está com turno aberto pela guarnição 2
  const c = await rpc(U.atendente, `select public.criar_ocorrencia(p_endereco => 'Rua Cancela, 9', p_lat => -25.4, p_lng => -49.2, p_client_id => $1)`, [cid()]);
  const d = await rpc(U.atendente, 'select public.despachar($1, $2, $3)', [c.ocorrencia_id, ids.v2, cid()]);
  await rpc(U.guarnicao2, 'select public.responder_despacho($1, true, null, $2)', [d.despacho_id, cid()]);
  assert.match(await erroDe(rpc(U.guarnicao1, `select public.cancelar_ocorrencia($1, 'x', $2)`, [c.ocorrencia_id, cid()])), /E_VIATURA_NAO_E_SUA/);
  const cidCanc = cid();
  await rpc(U.guarnicao2, `select public.cancelar_ocorrencia($1, 'Solicitante cancelou', $2, now(), -25.41, -49.21)`, [c.ocorrencia_id, cidCanc]);
  const rep = await rpc(U.guarnicao2, `select public.cancelar_ocorrencia($1, 'Solicitante cancelou', $2)`, [c.ocorrencia_id, cidCanc]);
  assert.equal(rep.duplicado, true);
  const o = await db.query('select situacao, desfecho, motivo_cancelamento from public.ocorrencias where id = $1', [c.ocorrencia_id]);
  assert.deepEqual(o.rows[0], { situacao: 'cancelada', desfecho: 'cancelado', motivo_cancelamento: 'Solicitante cancelou' });
  assert.equal((await db.query('select situacao from public.viaturas where id = $1', [ids.v2])).rows[0].situacao, 'disponivel');

  // guarnição não cancela ocorrência que já está no local (lá usa o desfecho) nem a aberta
  const c2 = await rpc(U.atendente, `select public.criar_ocorrencia(p_endereco => 'Rua Aberta, 1', p_lat => -25.4, p_lng => -49.2, p_client_id => $1)`, [cid()]);
  assert.match(await erroDe(rpc(U.guarnicao2, `select public.cancelar_ocorrencia($1, 'x', $2)`, [c2.ocorrencia_id, cid()])), /E_VIATURA_NAO_E_SUA/);
  await rpc(U.atendente, `select public.cancelar_ocorrencia($1, 'Trote', $2)`, [c2.ocorrencia_id, cid()]);
  assert.match(await erroDe(rpc(U.atendente, `select public.cancelar_ocorrencia($1, 'de novo', $2)`, [c2.ocorrencia_id, cid()])), /E_PASSAGEM_NAO_PERMITIDA/);
  assert.equal((await db.query(`select count(*)::int n from pg_proc where proname = 'cancelar_ocorrencia'`)).rows[0].n, 1);
});

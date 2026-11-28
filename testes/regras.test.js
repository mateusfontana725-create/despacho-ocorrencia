import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  proximaSituacao, situacaoViaturaPara, proximaAcaoGuarnicao, distanciaKm, formatarDuracao,
  ordenarFila, sugerirViaturas, percentil, media, DESFECHOS,
} from '../public/js/regras.js';

test('fluxo completo com hospital', () => {
  let s = 'aberta';
  s = proximaSituacao(s, 'despachada'); assert.equal(s, 'despachada');
  s = proximaSituacao(s, 'aceita'); assert.equal(s, 'a_caminho');
  s = proximaSituacao(s, 'no_local'); assert.equal(s, 'no_local');
  s = proximaSituacao(s, 'desfecho', 'encaminhado_hospital'); assert.equal(s, 'transportando');
  s = proximaSituacao(s, 'no_hospital'); assert.equal(s, 'no_hospital');
  s = proximaSituacao(s, 'liberada'); assert.equal(s, 'encerrada');
});

test('desfechos que não passam pelo hospital encerram no local', () => {
  for (const d of Object.keys(DESFECHOS).filter((d) => d !== 'encaminhado_hospital')) {
    assert.equal(proximaSituacao('no_local', 'desfecho', d), 'encerrada', d);
  }
  assert.equal(proximaSituacao('no_local', 'desfecho', 'inventado'), null);
});

test('recusa devolve para a fila', () => {
  assert.equal(proximaSituacao('despachada', 'recusada'), 'aberta');
});

test('passagens proibidas', () => {
  assert.equal(proximaSituacao('despachada', 'no_hospital'), null);
  assert.equal(proximaSituacao('aberta', 'aceita'), null);
  assert.equal(proximaSituacao('a_caminho', 'despachada'), null);
  assert.equal(proximaSituacao('encerrada', 'cancelada'), null);
  assert.equal(proximaSituacao('cancelada', 'despachada'), null);
  assert.equal(proximaSituacao('no_local', 'liberada'), null);
});

test('situação da viatura e próxima ação', () => {
  assert.equal(situacaoViaturaPara('a_caminho'), 'empenhada');
  assert.equal(situacaoViaturaPara('encerrada'), 'disponivel');
  assert.equal(proximaAcaoGuarnicao('despachada'), 'responder');
  assert.equal(proximaAcaoGuarnicao('no_hospital'), 'liberada');
  assert.equal(proximaAcaoGuarnicao('encerrada'), null);
});

test('distância e duração', () => {
  const curitiba = { lat: -25.4284, lng: -49.2733 };
  const pontaGrossa = { lat: -25.0945, lng: -50.1633 };
  const km = distanciaKm(curitiba, pontaGrossa);
  assert.ok(km > 95 && km < 105, `km=${km}`);
  assert.equal(distanciaKm(curitiba, null), null);
  assert.equal(formatarDuracao(45), '45s');
  assert.equal(formatarDuracao(75), '1min 15s');
  assert.equal(formatarDuracao(3725), '1h 02min');
  assert.equal(formatarDuracao(null), '—');
});

test('fila ordena por prioridade e espera', () => {
  const f = ordenarFila([
    { id: 1, prioridade: 'verde', criada_em: '2026-01-01T10:00:00Z' },
    { id: 2, prioridade: 'vermelho', criada_em: '2026-01-01T10:05:00Z' },
    { id: 3, prioridade: 'vermelho', criada_em: '2026-01-01T10:01:00Z' },
    { id: 4, prioridade: 'amarelo', criada_em: '2026-01-01T09:00:00Z' },
  ]);
  assert.deepEqual(f.map((o) => o.id), [3, 2, 4, 1]);
});

test('sugestão usa último toque, senão a base, e só disponíveis', () => {
  const ponto = { lat: -25.43, lng: -49.27 };
  const bases = [{ id: 'b1', lat: -25.50, lng: -49.30 }];
  const s = sugerirViaturas([
    { id: 'longe', situacao: 'disponivel', ultima_lat: -25.9, ultima_lng: -49.9 },
    { id: 'base', situacao: 'disponivel', base_id: 'b1' },
    { id: 'perto', situacao: 'disponivel', ultima_lat: -25.431, ultima_lng: -49.271 },
    { id: 'ocupada', situacao: 'empenhada', ultima_lat: -25.43, ultima_lng: -49.27 },
    { id: 'sem_pos', situacao: 'disponivel' },
  ], ponto, bases);
  assert.deepEqual(s.map((v) => v.id), ['perto', 'base', 'longe', 'sem_pos']);
  assert.equal(s[1].origem.fonte, 'base');
});

test('percentil e média', () => {
  assert.equal(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9.1);
  assert.equal(percentil([null, 5], 90), 5);
  assert.equal(percentil([], 90), null);
  assert.equal(media([2, 4, null]), 3);
});

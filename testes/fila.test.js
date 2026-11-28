import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FilaOffline, ErroDeRede } from '../public/js/fila.js';

const item = (n) => ({ rpc: 'registrar_evento', args: { n }, client_id: 'cliente-' + n, em: new Date().toISOString() });

test('envia em ordem e esvazia', async () => {
  const enviados = [];
  const fila = new FilaOffline({ enviar: async (i) => { enviados.push(i.args.n); } });
  fila.adicionar(item(1)); fila.adicionar(item(2)); fila.adicionar(item(3));
  const r = await fila.processar();
  assert.deepEqual(enviados, [1, 2, 3]);
  assert.deepEqual(r, { enviados: 3, falhas: 0, restantes: 0 });
});

test('sem rede para no primeiro item e mantém a ordem', async () => {
  let online = false;
  const enviados = [];
  const fila = new FilaOffline({
    enviar: async (i) => { if (!online) throw new ErroDeRede(); enviados.push(i.args.n); },
  });
  fila.adicionar(item(1)); fila.adicionar(item(2));
  let r = await fila.processar();
  assert.equal(r.restantes, 2);
  assert.equal(fila.itens()[0].tentativas, 1);
  online = true;
  r = await fila.processar();
  assert.deepEqual(enviados, [1, 2]);
  assert.equal(r.restantes, 0);
});

test('recusa do servidor tira o item e segue para o próximo', async () => {
  const falhas = [];
  const enviados = [];
  const fila = new FilaOffline({
    enviar: async (i) => { if (i.args.n === 1) throw new Error('E_PASSAGEM_NAO_PERMITIDA'); enviados.push(i.args.n); },
    aoFalhar: (i, e) => falhas.push([i.args.n, e.message]),
  });
  fila.adicionar(item(1)); fila.adicionar(item(2));
  const r = await fila.processar();
  assert.deepEqual(falhas, [[1, 'E_PASSAGEM_NAO_PERMITIDA']]);
  assert.deepEqual(enviados, [2]);
  assert.deepEqual(r, { enviados: 1, falhas: 1, restantes: 0 });
});

test('mesmo client_id não entra duas vezes', () => {
  const fila = new FilaOffline({ enviar: async () => {} });
  fila.adicionar(item(1)); fila.adicionar(item(1));
  assert.equal(fila.tamanho, 1);
});

test('fila sobrevive a "recarregar a página" (mesmo armazenamento)', async () => {
  const dados = {};
  const armazenamento = { getItem: (k) => dados[k] ?? null, setItem: (k, v) => { dados[k] = v; }, removeItem: (k) => { delete dados[k]; } };
  const a = new FilaOffline({ armazenamento, enviar: async () => { throw new ErroDeRede(); } });
  a.adicionar(item(7));
  await a.processar();
  const enviados = [];
  const b = new FilaOffline({ armazenamento, enviar: async (i) => { enviados.push(i.args.n); } });
  await b.processar();
  assert.deepEqual(enviados, [7]);
});

test('processar simultâneo não envia duas vezes', async () => {
  let n = 0;
  const fila = new FilaOffline({ enviar: async () => { n++; await new Promise((r) => setTimeout(r, 5)); } });
  fila.adicionar(item(1));
  await Promise.all([fila.processar(), fila.processar()]);
  assert.equal(n, 1);
});

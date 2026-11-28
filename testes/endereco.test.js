import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectarCep, detectarCoordenada, separarNumero, resultado, deduplicar, ordenar, siglaUf } from '../lib/endereco.js';

test('CEP', () => {
  assert.equal(detectarCep('80020-320'), '80020320');
  assert.equal(detectarCep('80020320'), '80020320');
  assert.equal(detectarCep('CEP 80020 320'), '80020320');
  assert.equal(detectarCep('Rua 80020'), null);
  assert.equal(detectarCep('800203200'), null);
});

test('coordenada', () => {
  assert.deepEqual(detectarCoordenada('-25.4305, -49.2699'), { lat: -25.4305, lng: -49.2699 });
  assert.deepEqual(detectarCoordenada('-25,4305 -49,2699'), { lat: -25.4305, lng: -49.2699 });
  assert.equal(detectarCoordenada('Rua 24 300'), null);
  assert.equal(detectarCoordenada('95.1, 10.2'), null);
});

test('separar número', () => {
  assert.deepEqual(separarNumero('Rua XV de Novembro, 500'), { rua: 'Rua XV de Novembro', numero: '500', resto: '' });
  assert.deepEqual(separarNumero('Rua XV de Novembro, 500 - Centro, Curitiba'), { rua: 'Rua XV de Novembro', numero: '500', resto: 'Centro, Curitiba' });
  assert.deepEqual(separarNumero('Rua 24 de Maio 300'), { rua: 'Rua 24 de Maio', numero: '300', resto: '' });
  assert.deepEqual(separarNumero('Av. Sete de Setembro nº 2775 Curitiba'), { rua: 'Av. Sete de Setembro', numero: '2775', resto: 'Curitiba' });
  assert.deepEqual(separarNumero('Rua Marechal Deodoro'), { rua: 'Rua Marechal Deodoro', numero: null, resto: '' });
  assert.equal(separarNumero('Rua 24 de Maio').numero, null);
});

test('resultado aproximado guarda o número digitado', () => {
  const r = resultado({ rua: 'Rua XV de Novembro', bairro: 'Centro', cidade: 'Curitiba', uf: 'PR', lat: -25.43, lng: -49.27, numeroDigitado: '500', fonte: 'osm' });
  assert.equal(r.principal, 'Rua XV de Novembro, 500');
  assert.equal(r.aproximado, true);
  assert.equal(r.rotulo, 'Rua XV de Novembro, 500 — Centro, Curitiba/PR');
  const exato = resultado({ rua: 'Rua A', numero: '10', lat: 1, lng: 1, numeroDigitado: '10' });
  assert.equal(exato.aproximado, false);
});

test('deduplicar e ordenar', () => {
  const a = { principal: 'Rua A, 1', secundario: 'Centro, Curitiba/PR', lat: -25.43001, lng: -49.27001, aproximado: true };
  const b = { principal: 'rua a, 1', secundario: 'Centro, Curitiba/PR', lat: -25.43002, lng: -49.27002, aproximado: true };
  const c = { principal: 'Rua A, 1', secundario: 'Sé, São Paulo/SP', lat: -23.5, lng: -46.6, aproximado: false };
  assert.equal(deduplicar([a, b, c]).length, 2);
  const centro = { lat: -25.43, lng: -49.27 };
  assert.equal(ordenar([c, a], centro)[0], a); // perto (mesmo aproximado) antes do exato em outro estado
  const d = { principal: 'Rua A, 1', lat: -25.44, lng: -49.28, aproximado: false };
  assert.equal(ordenar([a, d], centro)[0], d); // na região: exato antes do aproximado
  const poi = resultado({ nome: 'Shopping Mueller', rua: 'Avenida Cândido de Abreu', numero: '127', lat: 1, lng: 1 });
  assert.equal(poi.principal, 'Shopping Mueller — Avenida Cândido de Abreu, 127');
  assert.equal(siglaUf('Paraná'), 'PR');
});

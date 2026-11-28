// Busca pelo Google com respostas simuladas (sem chamar a internet)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geocodificar, detalheGoogle } from '../lib/geocodificador.js';

const env = { GEOCODER_PROVIDER: 'google', GEOCODER_API_KEY: 'chave-teste', MAPA_CENTRO: '-25.4284,-49.2733' };

function simular(respostas) {
  const chamadas = [];
  globalThis.fetch = async (url, op = {}) => {
    const u = String(url);
    chamadas.push({ url: u, op });
    const chave = Object.keys(respostas).find((k) => u.includes(k));
    const corpo = chave ? respostas[chave] : {};
    return { ok: true, status: 200, json: async () => corpo };
  };
  return chamadas;
}

const geocodeOk = {
  status: 'OK',
  results: [{
    formatted_address: 'R. Quinze de Novembro, 500 - Centro, Curitiba - PR, 80020-310, Brasil',
    geometry: { location: { lat: -25.43123, lng: -49.27011 }, location_type: 'ROOFTOP' },
    types: ['street_address'],
    address_components: [
      { long_name: '500', short_name: '500', types: ['street_number'] },
      { long_name: 'Rua Quinze de Novembro', short_name: 'R. Quinze de Novembro', types: ['route'] },
      { long_name: 'Centro', short_name: 'Centro', types: ['sublocality_level_1', 'sublocality'] },
      { long_name: 'Curitiba', short_name: 'Curitiba', types: ['administrative_area_level_2'] },
      { long_name: 'Paraná', short_name: 'PR', types: ['administrative_area_level_1'] },
      { long_name: '80020-310', short_name: '80020-310', types: ['postal_code'] },
    ],
  }],
};
const autocompleteOk = {
  suggestions: [
    { placePrediction: { placeId: 'abc123', text: { text: 'Rua XV de Novembro, 500 - Centro, Curitiba - PR' },
      structuredFormat: { mainText: { text: 'Rua XV de Novembro, 500' }, secondaryText: { text: 'Centro, Curitiba - PR' } } } },
    { placePrediction: { placeId: 'def456', text: { text: 'Rua XV de Novembro, 500 - Centro, Colombo - PR' },
      structuredFormat: { mainText: { text: 'Rua XV de Novembro, 500' }, secondaryText: { text: 'Centro, Colombo - PR' } } } },
  ],
};

test('google: endereço com número vem exato e com coordenada; sugestões vêm em seguida', async () => {
  const chamadas = simular({ 'geocode/json': geocodeOk, 'places:autocomplete': autocompleteOk });
  const r = await geocodificar({ q: 'Rua XV de Novembro, 500 Curitiba' }, env);
  assert.equal(r[0].principal, 'Rua Quinze de Novembro, 500');
  assert.equal(r[0].exato, true);
  assert.equal(r[0].aproximado, false);
  assert.equal(r[0].lat, -25.43123);
  const sugestao = r.find((x) => x.place_id === 'def456');
  assert.ok(sugestao, 'sugestão de Colombo presente');
  assert.equal(sugestao.lat, null);
  const auto = chamadas.find((c) => c.url.includes('places:autocomplete'));
  assert.equal(auto.op.headers['X-Goog-Api-Key'], 'chave-teste');
  assert.deepEqual(JSON.parse(auto.op.body).includedRegionCodes, ['br']);
});

test('google: escolher a sugestão busca a coordenada pelo place_id', async () => {
  const chamadas = simular({
    'places/abc123': {
      location: { latitude: -25.4312, longitude: -49.2701 }, types: ['street_address'],
      addressComponents: [
        { longText: '500', shortText: '500', types: ['street_number'] },
        { longText: 'Rua XV de Novembro', shortText: 'R. XV de Novembro', types: ['route'] },
        { longText: 'Curitiba', shortText: 'Curitiba', types: ['administrative_area_level_2'] },
        { longText: 'Paraná', shortText: 'PR', types: ['administrative_area_level_1'] },
      ],
    },
  });
  const [r] = await detalheGoogle('abc123', env);
  assert.equal(r.principal, 'Rua XV de Novembro, 500');
  assert.equal(r.exato, true);
  assert.equal(r.lat, -25.4312);
  assert.match(chamadas[0].op.headers['X-Goog-FieldMask'], /location/);
});

test('google: Geocoding sem o número da casa não é marcado como exato', async () => {
  simular({
    'geocode/json': { status: 'OK', results: [{ ...geocodeOk.results[0], geometry: { location: { lat: -25.43, lng: -49.27 }, location_type: 'GEOMETRIC_CENTER' },
      address_components: geocodeOk.results[0].address_components.filter((c) => !c.types.includes('street_number')) }] },
    'places:autocomplete': { suggestions: [] },
  });
  const r = await geocodificar({ q: 'Rua Quinze de Novembro, 9999 Curitiba' }, env);
  assert.ok(r.every((x) => !x.exato), 'sem número no Google = não exato');
});

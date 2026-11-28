// Leitura do que o atendente digitou na busca: CEP, coordenada ou endereço com número.
// Módulo puro (testado em testes/endereco.test.js).

/** "80020-320", "80020320", "cep 80020 320" -> "80020320" (ou null) */
export function detectarCep(texto) {
  const t = String(texto || '').trim();
  const m = t.match(/^(?:cep\s*)?(\d{5})[-.\s]?(\d{3})$/i);
  return m ? m[1] + m[2] : null;
}

/** "-25.4305, -49.2699" ou "-25,4305 -49,2699" -> { lat, lng } (ou null) */
export function detectarCoordenada(texto) {
  const t = String(texto || '').trim();
  const m = t.match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1].replace(',', '.'));
  const lng = Number(m[2].replace(',', '.'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (!m[1].match(/[.,]/) || !m[2].match(/[.,]/)) return null; // exige casas decimais (evita "Rua 24 300")
  return { lat, lng };
}

/**
 * Separa o número da casa do resto do endereço.
 * "Rua XV de Novembro, 500 - Centro, Curitiba" -> { rua: "Rua XV de Novembro", numero: "500", resto: "Centro, Curitiba" }
 * "Rua 24 de Maio 300" -> { rua: "Rua 24 de Maio", numero: "300", resto: "" }
 */
export function separarNumero(texto) {
  const t = String(texto || '').trim().replace(/\s+/g, ' ');
  // 1) número logo depois de vírgula: "Rua X, 123" / "Rua X, nº 123"
  let m = t.match(/^(.*?),\s*(?:n[º°o.]?\s*)?(\d{1,6}[a-z]?)\b\s*(?:[-,]\s*)?(.*)$/i);
  if (m && m[1].trim()) return { rua: m[1].trim(), numero: m[2], resto: m[3].trim() };
  // 2) "nº 123" em qualquer lugar
  m = t.match(/^(.*?)\s+n[º°o.]\s*(\d{1,6}[a-z]?)\b\s*(?:[-,]\s*)?(.*)$/i);
  if (m && m[1].trim()) return { rua: m[1].trim(), numero: m[2], resto: m[3].trim() };
  // 3) último número solto que não faz parte do nome ("24 de Maio")
  const numeros = [...t.matchAll(/\b(\d{1,6}[a-z]?)\b/gi)];
  for (let i = numeros.length - 1; i >= 0; i--) {
    const n = numeros[i];
    const depois = t.slice(n.index + n[0].length);
    const antes = t.slice(0, n.index).trim();
    if (/^\s+de\b/i.test(depois) || !antes) continue;
    return { rua: antes.replace(/[,\s-]+$/, ''), numero: n[1], resto: depois.replace(/^[\s,-]+/, '').trim() };
  }
  return { rua: t, numero: null, resto: '' };
}

const SEM_ACENTO = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Junta resultados iguais: mesmo texto, ou mesmo endereço a menos de ~400 m (trechos da mesma rua) */
export function deduplicar(lista) {
  const mantidos = [];
  for (const r of lista) {
    const texto = SEM_ACENTO(r.principal);
    const igual = mantidos.some((m) => SEM_ACENTO(m.principal) === texto
      && (SEM_ACENTO(m.secundario) === SEM_ACENTO(r.secundario) || distanciaKm(m, r) < 0.4));
    if (!igual) mantidos.push(r);
  }
  return mantidos;
}

function distanciaKm(a, b) {
  const R = 6371;
  const rad = (g) => (g * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Ordena: primeiro o que está na região do COBOM (até raioKm do centro do mapa);
 * dentro da região, número exato antes do aproximado; depois o mais perto.
 */
export function ordenar(lista, centro, raioKm = 150) {
  const nota = (r) => {
    const longe = centro && distanciaKm(r, centro) > raioKm ? 2 : 0;
    return longe + (r.aproximado ? 1 : 0);
  };
  return [...lista].sort((a, b) => nota(a) - nota(b) || (centro ? distanciaKm(a, centro) - distanciaKm(b, centro) : 0));
}

/** Monta o resultado padronizado */
export function resultado({ rua, numero, nome, bairro, cidade, uf, cep, lat, lng, numeroDigitado, fonte, tipo }) {
  const base = rua || nome || '';
  const temNumero = Boolean(numero);
  const n = numero || numeroDigitado || null;
  const ruaComNumero = rua ? (n ? `${rua}, ${n}` : rua) : '';
  const principal = nome && rua && nome !== rua ? `${nome} — ${ruaComNumero}` : (ruaComNumero || base);
  const secundario = [bairro, cidade && uf ? `${cidade}/${uf}` : cidade || uf, cep ? `CEP ${cep}` : null].filter(Boolean).join(', ');
  return {
    principal,
    endereco: ruaComNumero || base, // só o endereço, sem nome de estabelecimento
    secundario,
    rotulo: secundario ? `${principal} — ${secundario}` : principal,
    lat: Number(lat),
    lng: Number(lng),
    aproximado: Boolean(numeroDigitado) && !temNumero,
    exato: temNumero, // o mapa tem exatamente esse número
    fonte,
    tipo: tipo || null,
  };
}

const UFS = {
  acre: 'AC', alagoas: 'AL', amapa: 'AP', amazonas: 'AM', bahia: 'BA', ceara: 'CE', 'distrito federal': 'DF', 'espirito santo': 'ES',
  goias: 'GO', maranhao: 'MA', 'mato grosso': 'MT', 'mato grosso do sul': 'MS', 'minas gerais': 'MG', para: 'PA', paraiba: 'PB',
  parana: 'PR', pernambuco: 'PE', piaui: 'PI', 'rio de janeiro': 'RJ', 'rio grande do norte': 'RN', 'rio grande do sul': 'RS',
  rondonia: 'RO', roraima: 'RR', 'santa catarina': 'SC', 'sao paulo': 'SP', sergipe: 'SE', tocantins: 'TO',
};
export function siglaUf(estado) {
  if (!estado) return null;
  if (/^[A-Z]{2}$/.test(estado)) return estado;
  return UFS[SEM_ACENTO(estado)] || estado;
}

/** É um link do Google Maps? (completo ou curto do botão "Compartilhar") */
export function ehLinkGoogleMaps(texto) {
  return /^https?:\/\/(?:www\.)?(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(String(texto || '').trim());
}

/**
 * Tira a coordenada de um link do Google Maps.
 * Prefere o pino do lugar (!3d…!4d…) ao centro da tela (@lat,lng).
 */
export function coordenadaDoLink(url) {
  const u = decodeURIComponent(String(url || ''));
  const pino = u.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  const param = u.match(/[?&](?:q|query|ll|center|destination|daddr)=(?:loc:)?(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  const arroba = u.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  const m = pino || param || arroba;
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** Nome do lugar no link (".../maps/place/Hospital+Cajuru/...") */
export function nomeDoLink(url) {
  const m = String(url || '').match(/\/maps\/place\/([^/@?]+)/);
  if (!m) return null;
  try { return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim() || null; } catch { return null; }
}

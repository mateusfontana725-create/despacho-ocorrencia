// Utilidades das funções da Vercel
export function enviarJson(res, status, dados, cacheSeg = 0) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheSeg > 0 ? `public, max-age=${cacheSeg}` : 'no-store');
  res.end(JSON.stringify(dados));
}

export function numero(v) {
  const n = Number(v);
  return v === undefined || v === null || v === '' || Number.isNaN(n) ? null : n;
}

export async function lerCorpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const partes = [];
  for await (const p of req) partes.push(p);
  try { return JSON.parse(Buffer.concat(partes).toString('utf8') || '{}'); } catch { return {}; }
}

export function consulta(req) {
  if (req.query && Object.keys(req.query).length) return req.query;
  const u = new URL(req.url, 'http://local');
  return Object.fromEntries(u.searchParams);
}

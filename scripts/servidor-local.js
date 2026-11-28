// Servidor local para testar sem a Vercel: serve public/ e executa as funções de api/.
// Uso: crie um .env (veja .env.exemplo) e rode "npm run dev". Abre em http://localhost:3000
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const publico = join(raiz, 'public');
const porta = Number(process.env.PORT || 3000);

if (existsSync(join(raiz, '.env'))) {
  for (const linha of readFileSync(join(raiz, '.env'), 'utf8').split('\n')) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${porta}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const nome = url.pathname.slice(5).replace(/[^a-z0-9-]/gi, '');
      const arquivo = join(raiz, 'api', nome + '.js');
      if (!existsSync(arquivo)) { res.statusCode = 404; return res.end('{}'); }
      req.query = Object.fromEntries(url.searchParams);
      const mod = await import(pathToFileURL(arquivo).href);
      return await mod.default(req, res);
    }
    let caminho = normalize(join(publico, decodeURIComponent(url.pathname)));
    if (!caminho.startsWith(publico)) { res.statusCode = 403; return res.end(); }
    if (url.pathname === '/') caminho = join(publico, 'index.html');
    else if (!extname(caminho) && existsSync(caminho + '.html')) caminho += '.html';
    const info = await stat(caminho).catch(() => null);
    if (!info || !info.isFile()) { res.statusCode = 404; return res.end('Não encontrado'); }
    res.setHeader('Content-Type', TIPOS[extname(caminho)] || 'application/octet-stream');
    res.end(await readFile(caminho));
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e.stack || e));
  }
}).listen(porta, () => console.log(`Despacho COBOM em http://localhost:${porta}`));

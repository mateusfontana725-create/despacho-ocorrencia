// Junta as migrações numeradas em supabase/schema.sql (arquivo único para colar no SQL Editor).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pasta = join(raiz, 'supabase', 'migracoes');
const arquivos = readdirSync(pasta).filter((a) => /^\d{3}_.*\.sql$/.test(a)).sort();
const cabecalho = `-- =====================================================================
-- Despacho COBOM — schema completo (gerado por "npm run schema")
-- NÃO edite aqui: edite supabase/migracoes/*.sql e rode "npm run schema".
-- Idempotente: pode colar e rodar no SQL Editor do Supabase quantas vezes quiser.
-- =====================================================================\n\n`;
const corpo = arquivos.map((a) => `-- >>> ${a}\n` + readFileSync(join(pasta, a), 'utf8')).join('\n\n');
writeFileSync(join(raiz, 'supabase', 'schema.sql'), cabecalho + corpo);
console.log(`schema.sql montado com ${arquivos.length} migrações: ${arquivos.join(', ')}`);

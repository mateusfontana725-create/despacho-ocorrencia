// POST /api/usuarios  { email, senha, nome, papel, unidade }
// Cria o login no Supabase Auth e já liga ao papel. Só gestor.
// Precisa de SUPABASE_SERVICE_ROLE_KEY (secreta, só na Vercel). Sem ela, crie o usuário no painel do Supabase
// e use "Definir papel" na gestão.
import { enviarJson, lerCorpo } from '../lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return enviarJson(res, 405, { erro: 'Use POST.' });
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  const servico = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon) return enviarJson(res, 500, { erro: 'Supabase não configurado na Vercel.' });
  if (!servico) {
    return enviarJson(res, 501, { erro: 'Criação de login pela gestão desligada (falta SUPABASE_SERVICE_ROLE_KEY). Crie o usuário no painel do Supabase e use "Definir papel".' });
  }

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return enviarJson(res, 401, { erro: 'Faça login.' });

  const { email, senha, nome = '', papel, unidade = null } = await lerCorpo(req);
  if (!email || !papel) return enviarJson(res, 400, { erro: 'Informe e-mail e papel.' });
  if (!senha || String(senha).length < 8) return enviarJson(res, 400, { erro: 'A senha precisa ter pelo menos 8 caracteres.' });

  const comoUsuario = { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // 1) quem chamou é gestor?
  const g = await fetch(`${url}/rest/v1/rpc/eh_gestor`, { method: 'POST', headers: comoUsuario, body: '{}' });
  if (!g.ok || (await g.json()) !== true) return enviarJson(res, 403, { erro: 'Só o gestor cria usuários.' });

  // 2) cria o login (se já existir, segue e só define o papel)
  // Chave nova (sb_secret_...) vai só no apikey; chave legada (eyJ...) também como Bearer.
  const cabecalhosServico = { apikey: servico, 'Content-Type': 'application/json' };
  if (!servico.startsWith('sb_')) cabecalhosServico.Authorization = `Bearer ${servico}`;
  const c = await fetch(`${url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: cabecalhosServico,
    body: JSON.stringify({ email: String(email).trim().toLowerCase(), password: String(senha), email_confirm: true, user_metadata: { nome } }),
  });
  let jaExistia = false;
  if (!c.ok) {
    const corpo = await c.json().catch(() => ({}));
    const msg = corpo.msg || corpo.message || corpo.error_description || '';
    if (c.status === 422 || /already/i.test(msg)) jaExistia = true;
    else return enviarJson(res, 502, { erro: 'Falha ao criar login: ' + (msg || c.status) });
  }

  // 3) define o papel com o token do gestor (fica na auditoria em nome dele)
  const p = await fetch(`${url}/rest/v1/rpc/definir_papel`, {
    method: 'POST',
    headers: comoUsuario,
    body: JSON.stringify({ p_email: email, p_papel: papel, p_nome: nome, p_unidade: unidade, p_ativo: true }),
  });
  if (!p.ok) {
    const corpo = await p.json().catch(() => ({}));
    return enviarJson(res, 400, { erro: corpo.message || 'Falha ao definir papel.', codigo: corpo.message });
  }
  return enviarJson(res, 200, { ok: true, usuario_id: await p.json(), ja_existia: jaExistia });
}

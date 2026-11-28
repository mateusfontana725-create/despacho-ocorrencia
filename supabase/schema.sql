-- =====================================================================
-- Despacho COBOM — schema completo (gerado por "npm run schema")
-- NÃO edite aqui: edite supabase/migracoes/*.sql e rode "npm run schema".
-- Idempotente: pode colar e rodar no SQL Editor do Supabase quantas vezes quiser.
-- =====================================================================

-- >>> 001_inicial.sql
-- =====================================================================
-- Despacho COBOM — migração 001: estrutura inicial
-- Idempotente: pode ser rodada mais de uma vez sem quebrar nada.
-- Regras: RLS em TODAS as tabelas; nenhuma escrita direta do front;
-- toda escrita passa por funções RPC SECURITY DEFINER.
-- =====================================================================

-- gen_random_uuid() já vem no Postgres 13+ (Supabase usa 15+), não precisa de extensão.

-- ---------------------------------------------------------------------
-- Tabelas de cadastro
-- ---------------------------------------------------------------------

create table if not exists public.usuarios_papeis (
  usuario_id  uuid primary key references auth.users(id) on delete cascade,
  nome        text not null default '',
  email       text,
  papel       text not null check (papel in ('atendente','despachante','guarnicao','gestor')),
  unidade     text,
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now()
);

create table if not exists public.bases (
  id        uuid primary key default gen_random_uuid(),
  nome      text not null,
  endereco  text,
  lat       double precision,
  lng       double precision,
  ativa     boolean not null default true,
  criado_em timestamptz not null default now()
);

create table if not exists public.hospitais (
  id        uuid primary key default gen_random_uuid(),
  nome      text not null,
  endereco  text,
  telefone  text,
  lat       double precision,
  lng       double precision,
  ativo     boolean not null default true,
  criado_em timestamptz not null default now()
);

create table if not exists public.naturezas (
  id                 uuid primary key default gen_random_uuid(),
  nome               text not null unique,
  prioridade_padrao  text not null default 'amarelo' check (prioridade_padrao in ('vermelho','amarelo','verde')),
  ativa              boolean not null default true,
  criado_em          timestamptz not null default now()
);

create table if not exists public.viaturas (
  id                   uuid primary key default gen_random_uuid(),
  prefixo              text not null unique,
  tipo                 text not null check (tipo in ('USA','USB','ABTR','UR','VTR','OUTRO')),
  base_id              uuid references public.bases(id),
  situacao             text not null default 'fora_de_servico'
                       check (situacao in ('fora_de_servico','disponivel','empenhada','no_local','transportando','no_hospital','indisponivel')),
  motivo_indisponivel  text,
  ultima_lat           double precision,
  ultima_lng           double precision,
  ultima_posicao_em    timestamptz,
  ativa                boolean not null default true,
  criado_em            timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Operação
-- ---------------------------------------------------------------------

create table if not exists public.turnos (
  id          uuid primary key default gen_random_uuid(),
  viatura_id  uuid not null references public.viaturas(id),
  aberto_por  uuid references auth.users(id),
  usuarios    uuid[] not null default '{}',     -- aparelhos/logins ligados ao turno
  equipe      jsonb not null default '[]',      -- [{ "nome": "...", "funcao": "..." }]
  inicio      timestamptz not null default now(),
  fim         timestamptz
);
create unique index if not exists turnos_um_aberto_por_viatura on public.turnos (viatura_id) where fim is null;

create table if not exists public.contador_ocorrencias (
  ano     int primary key,
  ultimo  int not null default 0
);

create table if not exists public.ocorrencias (
  id                       uuid primary key default gen_random_uuid(),
  numero                   text not null unique,      -- ex.: 2026-000123
  ano                      int not null,
  sequencia                int not null,
  criada_em                timestamptz not null default now(),
  atendimento_iniciado_em  timestamptz,               -- hora em que o formulário foi aberto
  atendente_id             uuid references auth.users(id),
  solicitante_nome         text,
  solicitante_telefone     text,
  endereco                 text not null,
  referencia               text,
  lat                      double precision not null,
  lng                      double precision not null,
  natureza_id              uuid references public.naturezas(id),
  prioridade               text not null check (prioridade in ('vermelho','amarelo','verde')),
  n_vitimas                int not null default 1 check (n_vitimas >= 0),
  descricao                text,
  situacao                 text not null default 'aberta'
                           check (situacao in ('aberta','despachada','a_caminho','no_local','transportando','no_hospital','encerrada','cancelada')),
  desfecho                 text check (desfecho in ('encaminhado_hospital','recusou_atendimento','atendido_no_local','obito','sem_vitima_no_local','trote','cancelado')),
  hospital_id              uuid references public.hospitais(id),
  observacao_desfecho      text,
  motivo_cancelamento      text,
  encerrada_em             timestamptz
);
create index if not exists ocorrencias_situacao on public.ocorrencias (situacao);
create index if not exists ocorrencias_criada_em on public.ocorrencias (criada_em desc);

create table if not exists public.despachos (
  id              uuid primary key default gen_random_uuid(),
  ocorrencia_id   uuid not null references public.ocorrencias(id),
  viatura_id      uuid not null references public.viaturas(id),
  enviado_por     uuid references auth.users(id),
  enviado_em      timestamptz not null default now(),
  aceito_em       timestamptz,
  recusado_em     timestamptz,
  motivo_recusa   text,
  encerrado_em    timestamptz
);
create index if not exists despachos_ocorrencia on public.despachos (ocorrencia_id);
create index if not exists despachos_viatura on public.despachos (viatura_id);
-- Um despacho ativo por viatura e por ocorrência (MVP: uma viatura por ocorrência)
create unique index if not exists despachos_ativo_viatura on public.despachos (viatura_id) where encerrado_em is null;
create unique index if not exists despachos_ativo_ocorrencia on public.despachos (ocorrencia_id) where encerrado_em is null;

create table if not exists public.eventos_ocorrencia (
  id             bigint generated always as identity primary key,
  ocorrencia_id  uuid references public.ocorrencias(id),   -- nulo para eventos só da viatura (turno, situação)
  viatura_id     uuid references public.viaturas(id),
  despacho_id    uuid references public.despachos(id),
  tipo           text not null check (tipo in (
                   'criada','despachada','aceita','recusada','no_local','saiu_do_local',
                   'no_hospital','liberada','encerrada','cancelada',
                   'turno_aberto','turno_encerrado','viatura_disponivel','viatura_indisponivel')),
  em             timestamptz not null,                     -- hora do aparelho (do toque)
  recebido_em    timestamptz not null default now(),       -- hora do servidor
  lat            double precision,
  lng            double precision,
  usuario_id     uuid references auth.users(id),
  motivo         text,
  dados          jsonb not null default '{}',
  client_id      text unique                                -- trava contra toque reenviado em dobro
);
create index if not exists eventos_ocorrencia_oc on public.eventos_ocorrencia (ocorrencia_id, em);
create index if not exists eventos_ocorrencia_viatura on public.eventos_ocorrencia (viatura_id, em);

create table if not exists public.auditoria (
  id           bigint generated always as identity primary key,
  tabela       text not null,
  registro_id  text,
  acao         text not null,
  dados        jsonb not null default '{}',
  usuario_id   uuid,
  em           timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Funções auxiliares (papéis e erros)
-- ---------------------------------------------------------------------

create or replace function public._erro(p_codigo text)
returns void language plpgsql as $$
begin
  raise exception '%', p_codigo using errcode = 'P0001';
end $$;

create or replace function public.meu_papel()
returns text language sql stable security definer set search_path = public as $$
  select papel from public.usuarios_papeis where usuario_id = auth.uid() and ativo
$$;

create or replace function public.eh_central()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.meu_papel() in ('atendente','despachante','gestor'), false)
$$;

create or replace function public.eh_gestor()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.meu_papel() = 'gestor', false)
$$;

create or replace function public.minha_viatura()
returns uuid language sql stable security definer set search_path = public as $$
  select viatura_id from public.turnos
   where fim is null and auth.uid() = any(usuarios)
   order by inicio desc limit 1
$$;

create or replace function public._exigir_central()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if not public.eh_central() then perform public._erro('E_SEM_PERMISSAO'); end if;
end $$;

create or replace function public._exigir_gestor()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if not public.eh_gestor() then perform public._erro('E_SEM_PERMISSAO'); end if;
end $$;

-- Quem pode mexer na viatura: a guarnição dela (turno aberto) ou a central (registro via rádio)
create or replace function public._exigir_operar_viatura(p_viatura uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if public.eh_central() then return; end if;
  if public.minha_viatura() is distinct from p_viatura then
    perform public._erro('E_VIATURA_NAO_E_SUA');
  end if;
end $$;

-- Hora do aparelho: usa a enviada, mas nunca no futuro (relógio adiantado) nem absurda.
create or replace function public._hora_aparelho(p_em timestamptz)
returns timestamptz language sql stable as $$
  select case
    when p_em is null then now()
    when p_em > now() + interval '2 minutes' then now()
    when p_em < now() - interval '3 days' then now()
    else p_em end
$$;

-- Trava pelo client_id: o mesmo toque reenviado nunca duplica.
-- Retorna true se o toque já foi processado antes.
create or replace function public._travar_toque(p_client_id text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_client_id is null or length(p_client_id) < 8 then
    perform public._erro('E_CLIENT_ID_INVALIDO');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_client_id, 0));
  return exists (select 1 from public.eventos_ocorrencia where client_id = p_client_id);
end $$;

-- Máquina de situações da ocorrência: dado (situação atual, evento) devolve a nova situação,
-- ou nulo se a passagem não é permitida. Espelhada em public/js/regras.js.
create or replace function public.proxima_situacao(p_situacao text, p_evento text, p_desfecho text default null)
returns text language sql immutable as $$
  select case
    when p_evento = 'despachada'    and p_situacao = 'aberta'        then 'despachada'
    when p_evento = 'aceita'        and p_situacao = 'despachada'    then 'a_caminho'
    when p_evento = 'recusada'      and p_situacao = 'despachada'    then 'aberta'
    when p_evento = 'no_local'      and p_situacao = 'a_caminho'     then 'no_local'
    when p_evento = 'desfecho'      and p_situacao = 'no_local'
         and p_desfecho = 'encaminhado_hospital'                     then 'transportando'
    when p_evento = 'desfecho'      and p_situacao = 'no_local'
         and p_desfecho in ('recusou_atendimento','atendido_no_local','obito','sem_vitima_no_local','trote','cancelado')
                                                                     then 'encerrada'
    when p_evento = 'no_hospital'   and p_situacao = 'transportando' then 'no_hospital'
    when p_evento = 'liberada'      and p_situacao = 'no_hospital'   then 'encerrada'
    when p_evento = 'cancelada'     and p_situacao in ('aberta','despachada','a_caminho','no_local','transportando','no_hospital')
                                                                     then 'cancelada'
    else null end
$$;

-- Situação da viatura que acompanha cada situação da ocorrência
create or replace function public._situacao_viatura_para(p_situacao_ocorrencia text)
returns text language sql immutable as $$
  select case p_situacao_ocorrencia
    when 'despachada'    then 'empenhada'
    when 'a_caminho'     then 'empenhada'
    when 'no_local'      then 'no_local'
    when 'transportando' then 'transportando'
    when 'no_hospital'   then 'no_hospital'
    else 'disponivel' end
$$;

create or replace function public._registrar_evento_interno(
  p_ocorrencia uuid, p_viatura uuid, p_despacho uuid, p_tipo text, p_em timestamptz,
  p_lat double precision, p_lng double precision, p_motivo text, p_client_id text,
  p_dados jsonb default '{}'
) returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  insert into public.eventos_ocorrencia
    (ocorrencia_id, viatura_id, despacho_id, tipo, em, lat, lng, usuario_id, motivo, client_id, dados)
  values
    (p_ocorrencia, p_viatura, p_despacho, p_tipo, public._hora_aparelho(p_em), p_lat, p_lng,
     auth.uid(), p_motivo, p_client_id, coalesce(p_dados, '{}'))
  returning id into v_id;

  -- A posição só é guardada nos toques (não há rastreio contínuo).
  if p_viatura is not null and p_lat is not null and p_lng is not null then
    update public.viaturas
       set ultima_lat = p_lat, ultima_lng = p_lng, ultima_posicao_em = public._hora_aparelho(p_em)
     where id = p_viatura;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- RPCs da central
-- ---------------------------------------------------------------------

create or replace function public.criar_ocorrencia(
  p_endereco text,
  p_lat double precision,
  p_lng double precision,
  p_natureza_id uuid default null,
  p_prioridade text default null,
  p_n_vitimas int default 1,
  p_descricao text default null,
  p_solicitante_nome text default null,
  p_solicitante_telefone text default null,
  p_referencia text default null,
  p_atendimento_iniciado_em timestamptz default null,
  p_client_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ano int := extract(year from now() at time zone 'America/Sao_Paulo');
  v_seq int;
  v_id uuid;
  v_numero text;
  v_prioridade text;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    select o.id, o.numero into v_id, v_numero
      from public.eventos_ocorrencia e join public.ocorrencias o on o.id = e.ocorrencia_id
     where e.client_id = p_client_id;
    return jsonb_build_object('ok', true, 'duplicado', true, 'ocorrencia_id', v_id, 'numero', v_numero);
  end if;

  if coalesce(trim(p_endereco), '') = '' then perform public._erro('E_ENDERECO_OBRIGATORIO'); end if;
  if p_lat is null or p_lng is null then perform public._erro('E_COORDENADA_OBRIGATORIA'); end if;
  -- Natureza opcional (ocorrência rápida); se vier, precisa existir
  if p_natureza_id is not null and not exists (select 1 from public.naturezas where id = p_natureza_id) then
    perform public._erro('E_NATUREZA_INVALIDA');
  end if;

  v_prioridade := coalesce(p_prioridade, (select prioridade_padrao from public.naturezas where id = p_natureza_id), 'amarelo');
  if v_prioridade not in ('vermelho','amarelo','verde') then perform public._erro('E_PRIORIDADE_INVALIDA'); end if;

  insert into public.contador_ocorrencias (ano, ultimo) values (v_ano, 1)
  on conflict (ano) do update set ultimo = public.contador_ocorrencias.ultimo + 1
  returning ultimo into v_seq;
  v_numero := v_ano::text || '-' || lpad(v_seq::text, 6, '0');

  insert into public.ocorrencias
    (numero, ano, sequencia, atendimento_iniciado_em, atendente_id, solicitante_nome, solicitante_telefone,
     endereco, referencia, lat, lng, natureza_id, prioridade, n_vitimas, descricao)
  values
    (v_numero, v_ano, v_seq, least(coalesce(p_atendimento_iniciado_em, now()), now()), auth.uid(),
     nullif(trim(p_solicitante_nome), ''), nullif(trim(p_solicitante_telefone), ''),
     trim(p_endereco), nullif(trim(p_referencia), ''), p_lat, p_lng, p_natureza_id, v_prioridade,
     greatest(coalesce(p_n_vitimas, 1), 0), nullif(trim(p_descricao), ''))
  returning id into v_id;

  perform public._registrar_evento_interno(v_id, null, null, 'criada', now(), p_lat, p_lng, null, p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false, 'ocorrencia_id', v_id, 'numero', v_numero);
end $$;

create or replace function public.despachar(
  p_ocorrencia_id uuid, p_viatura_id uuid, p_client_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ocorrencias%rowtype;
  v_vt public.viaturas%rowtype;
  v_despacho uuid;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    select despacho_id into v_despacho from public.eventos_ocorrencia where client_id = p_client_id;
    return jsonb_build_object('ok', true, 'duplicado', true, 'despacho_id', v_despacho);
  end if;

  select * into v_oc from public.ocorrencias where id = p_ocorrencia_id for update;
  if not found then perform public._erro('E_OCORRENCIA_NAO_ENCONTRADA'); end if;
  if public.proxima_situacao(v_oc.situacao, 'despachada') is null then
    perform public._erro('E_OCORRENCIA_JA_DESPACHADA');
  end if;

  select * into v_vt from public.viaturas where id = p_viatura_id for update;
  if not found or not v_vt.ativa then perform public._erro('E_VIATURA_NAO_ENCONTRADA'); end if;
  if v_vt.situacao <> 'disponivel' then perform public._erro('E_VIATURA_INDISPONIVEL'); end if;
  if not exists (select 1 from public.turnos where viatura_id = p_viatura_id and fim is null) then
    perform public._erro('E_VIATURA_SEM_TURNO');
  end if;

  insert into public.despachos (ocorrencia_id, viatura_id, enviado_por)
  values (p_ocorrencia_id, p_viatura_id, auth.uid())
  returning id into v_despacho;

  update public.ocorrencias set situacao = 'despachada' where id = p_ocorrencia_id;
  update public.viaturas set situacao = 'empenhada', motivo_indisponivel = null where id = p_viatura_id;

  perform public._registrar_evento_interno(p_ocorrencia_id, p_viatura_id, v_despacho, 'despachada', now(),
                                           null, null, null, p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false, 'despacho_id', v_despacho);
end $$;

create or replace function public.cancelar_ocorrencia(
  p_ocorrencia_id uuid, p_motivo text, p_client_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ocorrencias%rowtype;
  v_desp public.despachos%rowtype;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  if coalesce(trim(p_motivo), '') = '' then perform public._erro('E_MOTIVO_OBRIGATORIO'); end if;

  select * into v_oc from public.ocorrencias where id = p_ocorrencia_id for update;
  if not found then perform public._erro('E_OCORRENCIA_NAO_ENCONTRADA'); end if;
  if public.proxima_situacao(v_oc.situacao, 'cancelada') is null then
    perform public._erro('E_PASSAGEM_NAO_PERMITIDA');
  end if;

  select * into v_desp from public.despachos where ocorrencia_id = p_ocorrencia_id and encerrado_em is null for update;
  if found then
    update public.despachos set encerrado_em = now() where id = v_desp.id;
    update public.viaturas set situacao = 'disponivel' where id = v_desp.viatura_id;
  end if;

  update public.ocorrencias
     set situacao = 'cancelada', motivo_cancelamento = trim(p_motivo), encerrada_em = now()
   where id = p_ocorrencia_id;

  perform public._registrar_evento_interno(p_ocorrencia_id, v_desp.viatura_id, v_desp.id, 'cancelada', now(),
                                           null, null, trim(p_motivo), p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

-- ---------------------------------------------------------------------
-- RPCs da guarnição (também aceitas da central, para registro via rádio)
-- ---------------------------------------------------------------------

create or replace function public.responder_despacho(
  p_despacho_id uuid, p_aceitar boolean, p_motivo text default null, p_client_id text default null,
  p_em timestamptz default null, p_lat double precision default null, p_lng double precision default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_desp public.despachos%rowtype;
  v_oc public.ocorrencias%rowtype;
  v_nova text;
  v_em timestamptz := public._hora_aparelho(p_em);
begin
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;

  select * into v_desp from public.despachos where id = p_despacho_id for update;
  if not found then perform public._erro('E_DESPACHO_NAO_ENCONTRADO'); end if;
  perform public._exigir_operar_viatura(v_desp.viatura_id);
  if v_desp.encerrado_em is not null or v_desp.aceito_em is not null or v_desp.recusado_em is not null then
    perform public._erro('E_DESPACHO_JA_RESPONDIDO');
  end if;

  select * into v_oc from public.ocorrencias where id = v_desp.ocorrencia_id for update;
  v_nova := public.proxima_situacao(v_oc.situacao, case when p_aceitar then 'aceita' else 'recusada' end);
  if v_nova is null then perform public._erro('E_PASSAGEM_NAO_PERMITIDA'); end if;

  if p_aceitar then
    update public.despachos set aceito_em = v_em where id = v_desp.id;
    update public.ocorrencias set situacao = v_nova where id = v_oc.id;
    update public.viaturas set situacao = 'empenhada' where id = v_desp.viatura_id;
    perform public._registrar_evento_interno(v_oc.id, v_desp.viatura_id, v_desp.id, 'aceita', v_em,
                                             p_lat, p_lng, null, p_client_id);
  else
    if coalesce(trim(p_motivo), '') = '' then perform public._erro('E_MOTIVO_OBRIGATORIO'); end if;
    update public.despachos
       set recusado_em = v_em, motivo_recusa = trim(p_motivo), encerrado_em = now()
     where id = v_desp.id;
    update public.ocorrencias set situacao = v_nova where id = v_oc.id;   -- volta para 'aberta'
    update public.viaturas set situacao = 'disponivel' where id = v_desp.viatura_id;
    perform public._registrar_evento_interno(v_oc.id, v_desp.viatura_id, v_desp.id, 'recusada', v_em,
                                             p_lat, p_lng, trim(p_motivo), p_client_id);
  end if;
  return jsonb_build_object('ok', true, 'duplicado', false, 'situacao', v_nova);
end $$;

-- Eventos de etapa: no_local, no_hospital, liberada
create or replace function public.registrar_evento(
  p_ocorrencia_id uuid, p_tipo text, p_client_id text,
  p_em timestamptz default null, p_lat double precision default null, p_lng double precision default null,
  p_motivo text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ocorrencias%rowtype;
  v_desp public.despachos%rowtype;
  v_nova text;
  v_em timestamptz := public._hora_aparelho(p_em);
begin
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  if p_tipo not in ('no_local','no_hospital','liberada') then perform public._erro('E_TIPO_EVENTO_INVALIDO'); end if;

  select * into v_oc from public.ocorrencias where id = p_ocorrencia_id for update;
  if not found then perform public._erro('E_OCORRENCIA_NAO_ENCONTRADA'); end if;

  select * into v_desp from public.despachos
   where ocorrencia_id = p_ocorrencia_id and encerrado_em is null and aceito_em is not null
   for update;
  if not found then perform public._erro('E_SEM_DESPACHO_ATIVO'); end if;
  perform public._exigir_operar_viatura(v_desp.viatura_id);

  v_nova := public.proxima_situacao(v_oc.situacao, p_tipo);
  if v_nova is null then perform public._erro('E_PASSAGEM_NAO_PERMITIDA'); end if;

  update public.ocorrencias
     set situacao = v_nova,
         encerrada_em = case when v_nova = 'encerrada' then v_em else encerrada_em end
   where id = v_oc.id;
  if v_nova = 'encerrada' then
    update public.despachos set encerrado_em = v_em where id = v_desp.id;
  end if;
  update public.viaturas set situacao = public._situacao_viatura_para(v_nova) where id = v_desp.viatura_id;

  perform public._registrar_evento_interno(v_oc.id, v_desp.viatura_id, v_desp.id, p_tipo, v_em,
                                           p_lat, p_lng, nullif(trim(p_motivo), ''), p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false, 'situacao', v_nova);
end $$;

-- Desfecho no local. "Encaminhado ao hospital" segue para transporte; os demais encerram.
create or replace function public.encerrar_ocorrencia(
  p_ocorrencia_id uuid, p_desfecho text, p_hospital_id uuid default null, p_observacao text default null,
  p_client_id text default null, p_em timestamptz default null,
  p_lat double precision default null, p_lng double precision default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ocorrencias%rowtype;
  v_desp public.despachos%rowtype;
  v_nova text;
  v_em timestamptz := public._hora_aparelho(p_em);
begin
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;

  select * into v_oc from public.ocorrencias where id = p_ocorrencia_id for update;
  if not found then perform public._erro('E_OCORRENCIA_NAO_ENCONTRADA'); end if;

  select * into v_desp from public.despachos
   where ocorrencia_id = p_ocorrencia_id and encerrado_em is null and aceito_em is not null
   for update;
  if not found then perform public._erro('E_SEM_DESPACHO_ATIVO'); end if;
  perform public._exigir_operar_viatura(v_desp.viatura_id);

  if p_desfecho is null or p_desfecho not in
     ('encaminhado_hospital','recusou_atendimento','atendido_no_local','obito','sem_vitima_no_local','trote','cancelado') then
    perform public._erro('E_DESFECHO_INVALIDO');
  end if;
  if p_desfecho = 'encaminhado_hospital'
     and (p_hospital_id is null or not exists (select 1 from public.hospitais where id = p_hospital_id)) then
    perform public._erro('E_HOSPITAL_OBRIGATORIO');
  end if;

  v_nova := public.proxima_situacao(v_oc.situacao, 'desfecho', p_desfecho);
  if v_nova is null then perform public._erro('E_PASSAGEM_NAO_PERMITIDA'); end if;

  update public.ocorrencias
     set situacao = v_nova,
         desfecho = p_desfecho,
         hospital_id = case when p_desfecho = 'encaminhado_hospital' then p_hospital_id else null end,
         observacao_desfecho = nullif(trim(p_observacao), ''),
         encerrada_em = case when v_nova = 'encerrada' then v_em else null end
   where id = v_oc.id;
  if v_nova = 'encerrada' then
    update public.despachos set encerrado_em = v_em where id = v_desp.id;
  end if;
  update public.viaturas set situacao = public._situacao_viatura_para(v_nova) where id = v_desp.viatura_id;

  perform public._registrar_evento_interno(
    v_oc.id, v_desp.viatura_id, v_desp.id,
    case when v_nova = 'transportando' then 'saiu_do_local' else 'encerrada' end,
    v_em, p_lat, p_lng, nullif(trim(p_observacao), ''), p_client_id,
    jsonb_build_object('desfecho', p_desfecho, 'hospital_id', p_hospital_id));
  return jsonb_build_object('ok', true, 'duplicado', false, 'situacao', v_nova);
end $$;

-- ---------------------------------------------------------------------
-- Turno e situação da viatura
-- ---------------------------------------------------------------------

create or replace function public.abrir_turno(
  p_viatura_id uuid, p_equipe jsonb default '[]', p_client_id text default null,
  p_lat double precision default null, p_lng double precision default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_vt public.viaturas%rowtype;
  v_turno public.turnos%rowtype;
  v_atual uuid := public.minha_viatura();
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if coalesce(public.meu_papel(), '') not in ('guarnicao','gestor') then perform public._erro('E_SEM_PERMISSAO'); end if;
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true, 'viatura_id', v_atual);
  end if;
  if v_atual is not null and v_atual <> p_viatura_id then perform public._erro('E_JA_EM_OUTRO_TURNO'); end if;

  select * into v_vt from public.viaturas where id = p_viatura_id for update;
  if not found or not v_vt.ativa then perform public._erro('E_VIATURA_NAO_ENCONTRADA'); end if;
  if jsonb_typeof(coalesce(p_equipe, '[]')) <> 'array' then perform public._erro('E_EQUIPE_INVALIDA'); end if;

  select * into v_turno from public.turnos where viatura_id = p_viatura_id and fim is null for update;
  if found then
    -- Entra no turno já aberto (outro aparelho da mesma viatura)
    update public.turnos
       set usuarios = case when auth.uid() = any(usuarios) then usuarios else array_append(usuarios, auth.uid()) end,
           equipe = case when jsonb_array_length(coalesce(p_equipe, '[]')) > 0 then p_equipe else equipe end
     where id = v_turno.id;
  else
    insert into public.turnos (viatura_id, aberto_por, usuarios, equipe)
    values (p_viatura_id, auth.uid(), array[auth.uid()], coalesce(p_equipe, '[]'))
    returning * into v_turno;
    if v_vt.situacao = 'fora_de_servico' then
      update public.viaturas set situacao = 'disponivel', motivo_indisponivel = null where id = p_viatura_id;
    end if;
  end if;

  perform public._registrar_evento_interno(null, p_viatura_id, null, 'turno_aberto', now(), p_lat, p_lng, null,
                                           p_client_id, jsonb_build_object('equipe', p_equipe));
  return jsonb_build_object('ok', true, 'duplicado', false, 'turno_id', v_turno.id, 'viatura_id', p_viatura_id);
end $$;

create or replace function public.encerrar_turno(p_client_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_turno public.turnos%rowtype;
  v_vt public.viaturas%rowtype;
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  select * into v_turno from public.turnos where fim is null and auth.uid() = any(usuarios) for update;
  if not found then perform public._erro('E_SEM_TURNO'); end if;
  select * into v_vt from public.viaturas where id = v_turno.viatura_id for update;
  if v_vt.situacao not in ('disponivel','indisponivel','fora_de_servico') then
    perform public._erro('E_VIATURA_EM_OCORRENCIA');
  end if;
  update public.turnos set fim = now() where id = v_turno.id;
  update public.viaturas set situacao = 'fora_de_servico', motivo_indisponivel = null where id = v_turno.viatura_id;
  perform public._registrar_evento_interno(null, v_turno.viatura_id, null, 'turno_encerrado', now(),
                                           null, null, null, p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

create or replace function public.definir_situacao_viatura(
  p_viatura_id uuid, p_situacao text, p_motivo text default null, p_client_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_vt public.viaturas%rowtype;
begin
  perform public._exigir_operar_viatura(p_viatura_id);
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  if p_situacao not in ('disponivel','indisponivel') then perform public._erro('E_SITUACAO_INVALIDA'); end if;
  select * into v_vt from public.viaturas where id = p_viatura_id for update;
  if not found then perform public._erro('E_VIATURA_NAO_ENCONTRADA'); end if;
  if v_vt.situacao not in ('disponivel','indisponivel') then perform public._erro('E_VIATURA_EM_OCORRENCIA'); end if;
  if p_situacao = 'indisponivel' and coalesce(trim(p_motivo), '') = '' then perform public._erro('E_MOTIVO_OBRIGATORIO'); end if;

  update public.viaturas
     set situacao = p_situacao,
         motivo_indisponivel = case when p_situacao = 'indisponivel' then trim(p_motivo) else null end
   where id = p_viatura_id;
  perform public._registrar_evento_interno(null, p_viatura_id, null,
    case when p_situacao = 'indisponivel' then 'viatura_indisponivel' else 'viatura_disponivel' end,
    now(), null, null, nullif(trim(p_motivo), ''), p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

-- ---------------------------------------------------------------------
-- RPCs da gestão (cadastros) — tudo auditado
-- ---------------------------------------------------------------------

create or replace function public._auditar(p_tabela text, p_id text, p_acao text, p_dados jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.auditoria (tabela, registro_id, acao, dados, usuario_id)
  values (p_tabela, p_id, p_acao, coalesce(p_dados, '{}'), auth.uid())
$$;

create or replace function public.salvar_base(
  p_id uuid, p_nome text, p_endereco text default null,
  p_lat double precision default null, p_lng double precision default null, p_ativa boolean default true
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._exigir_gestor();
  if coalesce(trim(p_nome), '') = '' then perform public._erro('E_NOME_OBRIGATORIO'); end if;
  if p_id is null then
    insert into public.bases (nome, endereco, lat, lng, ativa) values (trim(p_nome), p_endereco, p_lat, p_lng, coalesce(p_ativa, true))
    returning id into v_id;
  else
    update public.bases set nome = trim(p_nome), endereco = p_endereco, lat = p_lat, lng = p_lng, ativa = coalesce(p_ativa, true)
     where id = p_id returning id into v_id;
    if v_id is null then perform public._erro('E_REGISTRO_NAO_ENCONTRADO'); end if;
  end if;
  perform public._auditar('bases', v_id::text, case when p_id is null then 'criar' else 'editar' end,
    jsonb_build_object('nome', p_nome, 'endereco', p_endereco, 'lat', p_lat, 'lng', p_lng, 'ativa', p_ativa));
  return v_id;
end $$;

create or replace function public.salvar_hospital(
  p_id uuid, p_nome text, p_endereco text default null, p_telefone text default null,
  p_lat double precision default null, p_lng double precision default null, p_ativo boolean default true
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._exigir_gestor();
  if coalesce(trim(p_nome), '') = '' then perform public._erro('E_NOME_OBRIGATORIO'); end if;
  if p_id is null then
    insert into public.hospitais (nome, endereco, telefone, lat, lng, ativo)
    values (trim(p_nome), p_endereco, p_telefone, p_lat, p_lng, coalesce(p_ativo, true))
    returning id into v_id;
  else
    update public.hospitais set nome = trim(p_nome), endereco = p_endereco, telefone = p_telefone,
           lat = p_lat, lng = p_lng, ativo = coalesce(p_ativo, true)
     where id = p_id returning id into v_id;
    if v_id is null then perform public._erro('E_REGISTRO_NAO_ENCONTRADO'); end if;
  end if;
  perform public._auditar('hospitais', v_id::text, case when p_id is null then 'criar' else 'editar' end,
    jsonb_build_object('nome', p_nome, 'endereco', p_endereco, 'telefone', p_telefone, 'lat', p_lat, 'lng', p_lng, 'ativo', p_ativo));
  return v_id;
end $$;

create or replace function public.salvar_natureza(
  p_id uuid, p_nome text, p_prioridade_padrao text default 'amarelo', p_ativa boolean default true
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._exigir_gestor();
  if coalesce(trim(p_nome), '') = '' then perform public._erro('E_NOME_OBRIGATORIO'); end if;
  if p_prioridade_padrao not in ('vermelho','amarelo','verde') then perform public._erro('E_PRIORIDADE_INVALIDA'); end if;
  if p_id is null then
    insert into public.naturezas (nome, prioridade_padrao, ativa) values (trim(p_nome), p_prioridade_padrao, coalesce(p_ativa, true))
    returning id into v_id;
  else
    update public.naturezas set nome = trim(p_nome), prioridade_padrao = p_prioridade_padrao, ativa = coalesce(p_ativa, true)
     where id = p_id returning id into v_id;
    if v_id is null then perform public._erro('E_REGISTRO_NAO_ENCONTRADO'); end if;
  end if;
  perform public._auditar('naturezas', v_id::text, case when p_id is null then 'criar' else 'editar' end,
    jsonb_build_object('nome', p_nome, 'prioridade_padrao', p_prioridade_padrao, 'ativa', p_ativa));
  return v_id;
end $$;

create or replace function public.salvar_viatura(
  p_id uuid, p_prefixo text, p_tipo text, p_base_id uuid default null, p_ativa boolean default true
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._exigir_gestor();
  if coalesce(trim(p_prefixo), '') = '' then perform public._erro('E_PREFIXO_OBRIGATORIO'); end if;
  if p_tipo not in ('USA','USB','ABTR','UR','VTR','OUTRO') then perform public._erro('E_TIPO_VIATURA_INVALIDO'); end if;
  if exists (select 1 from public.viaturas where upper(prefixo) = upper(trim(p_prefixo)) and id is distinct from p_id) then
    perform public._erro('E_PREFIXO_DUPLICADO');
  end if;
  if p_id is null then
    insert into public.viaturas (prefixo, tipo, base_id, ativa)
    values (upper(trim(p_prefixo)), p_tipo, p_base_id, coalesce(p_ativa, true))
    returning id into v_id;
  else
    update public.viaturas set prefixo = upper(trim(p_prefixo)), tipo = p_tipo, base_id = p_base_id, ativa = coalesce(p_ativa, true)
     where id = p_id returning id into v_id;
    if v_id is null then perform public._erro('E_REGISTRO_NAO_ENCONTRADO'); end if;
  end if;
  perform public._auditar('viaturas', v_id::text, case when p_id is null then 'criar' else 'editar' end,
    jsonb_build_object('prefixo', p_prefixo, 'tipo', p_tipo, 'base_id', p_base_id, 'ativa', p_ativa));
  return v_id;
end $$;

-- Liga um usuário já existente no Auth (pelo e-mail) a um papel.
create or replace function public.definir_papel(
  p_email text, p_papel text, p_nome text default '', p_unidade text default null, p_ativo boolean default true
) returns uuid language plpgsql security definer set search_path = public, auth as $$
declare v_id uuid;
begin
  perform public._exigir_gestor();
  if p_papel not in ('atendente','despachante','guarnicao','gestor') then perform public._erro('E_PAPEL_INVALIDO'); end if;
  select id into v_id from auth.users where lower(email) = lower(trim(p_email));
  if v_id is null then perform public._erro('E_USUARIO_NAO_ENCONTRADO'); end if;
  if v_id = auth.uid() and (p_papel <> 'gestor' or not coalesce(p_ativo, true)) then
    perform public._erro('E_NAO_PODE_REBAIXAR_A_SI');
  end if;
  insert into public.usuarios_papeis (usuario_id, nome, email, papel, unidade, ativo)
  values (v_id, coalesce(p_nome, ''), lower(trim(p_email)), p_papel, p_unidade, coalesce(p_ativo, true))
  on conflict (usuario_id) do update
     set nome = excluded.nome, email = excluded.email, papel = excluded.papel,
         unidade = excluded.unidade, ativo = excluded.ativo;
  perform public._auditar('usuarios_papeis', v_id::text, 'definir',
    jsonb_build_object('email', p_email, 'papel', p_papel, 'nome', p_nome, 'unidade', p_unidade, 'ativo', p_ativo));
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Tempos (todos calculados a partir dos eventos — nada digitado à mão)
-- ---------------------------------------------------------------------

create or replace view public.v_tempos_ocorrencia with (security_invoker = true) as
with ev as (
  select ocorrencia_id,
         min(em) filter (where tipo = 'despachada')    as t_despachada,
         max(em) filter (where tipo = 'aceita')        as t_aceita,
         min(em) filter (where tipo = 'no_local')      as t_no_local,
         min(em) filter (where tipo = 'saiu_do_local') as t_saiu,
         min(em) filter (where tipo = 'no_hospital')   as t_no_hospital,
         min(em) filter (where tipo = 'liberada')      as t_liberada,
         min(em) filter (where tipo = 'encerrada')     as t_encerrada,
         count(*) filter (where tipo = 'recusada')     as n_recusas,
         bool_or(recebido_em - em > interval '1 minute') as envio_atrasado
    from public.eventos_ocorrencia
   where ocorrencia_id is not null
   group by ocorrencia_id
), desp as (
  select distinct on (ocorrencia_id) ocorrencia_id, viatura_id, enviado_em, aceito_em
    from public.despachos where aceito_em is not null
   order by ocorrencia_id, aceito_em desc
)
select o.id as ocorrencia_id, o.numero, o.criada_em, o.situacao, o.desfecho, o.prioridade,
       o.natureza_id, n.nome as natureza, d.viatura_id, v.prefixo,
       extract(hour from o.criada_em at time zone 'America/Sao_Paulo')::int as hora_do_dia,
       ev.n_recusas, coalesce(ev.envio_atrasado, false) as envio_atrasado,
       extract(epoch from (o.criada_em - o.atendimento_iniciado_em))        as seg_atendimento,
       extract(epoch from (ev.t_despachada - o.criada_em))                  as seg_ate_despacho,
       extract(epoch from (d.aceito_em - d.enviado_em))                     as seg_aceite,
       extract(epoch from (ev.t_no_local - d.aceito_em))                    as seg_deslocamento,
       extract(epoch from (ev.t_no_local - o.criada_em))                    as seg_resposta_total,
       extract(epoch from (coalesce(ev.t_saiu, ev.t_encerrada) - ev.t_no_local)) as seg_no_local,
       extract(epoch from (ev.t_no_hospital - ev.t_saiu))                   as seg_transporte,
       extract(epoch from (ev.t_liberada - ev.t_no_hospital))               as seg_retencao_hospital,
       extract(epoch from (coalesce(ev.t_liberada, ev.t_encerrada) - d.enviado_em)) as seg_ciclo_viatura
  from public.ocorrencias o
  left join ev on ev.ocorrencia_id = o.id
  left join desp d on d.ocorrencia_id = o.id
  left join public.viaturas v on v.id = d.viatura_id
  left join public.naturezas n on n.id = o.natureza_id;

-- ---------------------------------------------------------------------
-- RLS: ligado em TODAS as tabelas. Só leitura por política; escrita só via RPC.
-- ---------------------------------------------------------------------

alter table public.usuarios_papeis      enable row level security;
alter table public.bases                enable row level security;
alter table public.hospitais            enable row level security;
alter table public.naturezas            enable row level security;
alter table public.viaturas             enable row level security;
alter table public.turnos               enable row level security;
alter table public.contador_ocorrencias enable row level security;
alter table public.ocorrencias          enable row level security;
alter table public.despachos            enable row level security;
alter table public.eventos_ocorrencia   enable row level security;
alter table public.auditoria            enable row level security;

drop policy if exists usuarios_papeis_ler on public.usuarios_papeis;
create policy usuarios_papeis_ler on public.usuarios_papeis for select to authenticated
  using (usuario_id = auth.uid() or public.eh_central());

drop policy if exists bases_ler on public.bases;
create policy bases_ler on public.bases for select to authenticated using (public.meu_papel() is not null);

drop policy if exists hospitais_ler on public.hospitais;
create policy hospitais_ler on public.hospitais for select to authenticated using (public.meu_papel() is not null);

drop policy if exists naturezas_ler on public.naturezas;
create policy naturezas_ler on public.naturezas for select to authenticated using (public.meu_papel() is not null);

drop policy if exists viaturas_ler on public.viaturas;
create policy viaturas_ler on public.viaturas for select to authenticated using (public.meu_papel() is not null);

drop policy if exists turnos_ler on public.turnos;
create policy turnos_ler on public.turnos for select to authenticated
  using (public.eh_central() or auth.uid() = any(usuarios));

-- Guarnição só vê a ocorrência despachada para a própria viatura (despacho ativo ou das últimas 12 h)
drop policy if exists ocorrencias_ler on public.ocorrencias;
create policy ocorrencias_ler on public.ocorrencias for select to authenticated
  using (
    public.eh_central()
    or exists (
      select 1 from public.despachos d
       where d.ocorrencia_id = ocorrencias.id
         and d.viatura_id = public.minha_viatura()
         and (d.encerrado_em is null or d.enviado_em > now() - interval '12 hours')
    )
  );

drop policy if exists despachos_ler on public.despachos;
create policy despachos_ler on public.despachos for select to authenticated
  using (public.eh_central() or viatura_id = public.minha_viatura());

drop policy if exists eventos_ler on public.eventos_ocorrencia;
create policy eventos_ler on public.eventos_ocorrencia for select to authenticated
  using (public.eh_central() or viatura_id = public.minha_viatura());

drop policy if exists auditoria_ler on public.auditoria;
create policy auditoria_ler on public.auditoria for select to authenticated using (public.eh_gestor());

-- contador_ocorrencias: nenhuma política (ninguém lê direto)

-- Nenhum insert/update/delete direto do aparelho
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
revoke all on all tables in schema public from anon;
grant select on all tables in schema public to authenticated;

-- RPCs: só usuários logados executam
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as assinatura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('criar_ocorrencia','despachar','cancelar_ocorrencia','responder_despacho',
                         'registrar_evento','encerrar_ocorrencia','abrir_turno','encerrar_turno',
                         'definir_situacao_viatura','salvar_base','salvar_hospital','salvar_natureza',
                         'salvar_viatura','definir_papel','meu_papel','eh_central','eh_gestor',
                         'minha_viatura','proxima_situacao')
  loop
    execute format('revoke execute on function %s from public, anon', f.assinatura);
    execute format('grant execute on function %s to authenticated', f.assinatura);
  end loop;
  -- Funções internas (com _) não são chamáveis pelo front
  for f in
    select p.oid::regprocedure as assinatura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like '\_%'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.assinatura);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Realtime (atualização ao vivo da central e da guarnição)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['ocorrencias','despachos','viaturas','eventos_ocorrencia','turnos'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;


-- >>> 002_dados_iniciais.sql
-- =====================================================================
-- Despacho COBOM — migração 002: naturezas iniciais (idempotente)
-- Edite à vontade depois pela tela de gestão.
-- =====================================================================
insert into public.naturezas (nome, prioridade_padrao) values
  ('Parada cardiorrespiratória', 'vermelho'),
  ('Dificuldade respiratória',   'vermelho'),
  ('Afogamento',                 'vermelho'),
  ('Ferimento por arma',         'vermelho'),
  ('Acidente de trânsito',       'vermelho'),
  ('Inconsciente / desmaio',     'vermelho'),
  ('Convulsão',                  'amarelo'),
  ('Trabalho de parto',          'amarelo'),
  ('Queda',                      'amarelo'),
  ('Queimadura',                 'amarelo'),
  ('Intoxicação',                'amarelo'),
  ('Mal súbito',                 'amarelo'),
  ('Dor abdominal',              'verde'),
  ('Ferimento leve',             'verde'),
  ('Transporte inter-hospitalar','verde'),
  ('Outros',                     'amarelo')
on conflict (nome) do nothing;


-- >>> 003_ocorrencia_rapida_e_viaturas.sql
-- =====================================================================
-- Despacho COBOM — migração 003: ocorrência rápida e controle de viaturas pela central
-- Idempotente. Rode este arquivo no SQL Editor (ou o schema.sql inteiro de novo).
-- =====================================================================

-- A assinatura mudou (natureza com valor padrão): remove a antiga para não ficar duplicada
do $$ begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'criar_ocorrencia'
                and pg_get_function_arguments(p.oid) like '%p_natureza_id uuid,%') then
    drop function public.criar_ocorrencia(text, double precision, double precision, uuid, text, int, text, text, text, text, timestamptz, text);
  end if;
end $$;

create or replace function public.criar_ocorrencia(
  p_endereco text,
  p_lat double precision,
  p_lng double precision,
  p_natureza_id uuid default null,
  p_prioridade text default null,
  p_n_vitimas int default 1,
  p_descricao text default null,
  p_solicitante_nome text default null,
  p_solicitante_telefone text default null,
  p_referencia text default null,
  p_atendimento_iniciado_em timestamptz default null,
  p_client_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ano int := extract(year from now() at time zone 'America/Sao_Paulo');
  v_seq int;
  v_id uuid;
  v_numero text;
  v_prioridade text;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    select o.id, o.numero into v_id, v_numero
      from public.eventos_ocorrencia e join public.ocorrencias o on o.id = e.ocorrencia_id
     where e.client_id = p_client_id;
    return jsonb_build_object('ok', true, 'duplicado', true, 'ocorrencia_id', v_id, 'numero', v_numero);
  end if;

  if coalesce(trim(p_endereco), '') = '' then perform public._erro('E_ENDERECO_OBRIGATORIO'); end if;
  if p_lat is null or p_lng is null then perform public._erro('E_COORDENADA_OBRIGATORIA'); end if;
  -- Natureza opcional (ocorrência rápida); se vier, precisa existir
  if p_natureza_id is not null and not exists (select 1 from public.naturezas where id = p_natureza_id) then
    perform public._erro('E_NATUREZA_INVALIDA');
  end if;

  v_prioridade := coalesce(p_prioridade, (select prioridade_padrao from public.naturezas where id = p_natureza_id), 'amarelo');
  if v_prioridade not in ('vermelho','amarelo','verde') then perform public._erro('E_PRIORIDADE_INVALIDA'); end if;

  insert into public.contador_ocorrencias (ano, ultimo) values (v_ano, 1)
  on conflict (ano) do update set ultimo = public.contador_ocorrencias.ultimo + 1
  returning ultimo into v_seq;
  v_numero := v_ano::text || '-' || lpad(v_seq::text, 6, '0');

  insert into public.ocorrencias
    (numero, ano, sequencia, atendimento_iniciado_em, atendente_id, solicitante_nome, solicitante_telefone,
     endereco, referencia, lat, lng, natureza_id, prioridade, n_vitimas, descricao)
  values
    (v_numero, v_ano, v_seq, least(coalesce(p_atendimento_iniciado_em, now()), now()), auth.uid(),
     nullif(trim(p_solicitante_nome), ''), nullif(trim(p_solicitante_telefone), ''),
     trim(p_endereco), nullif(trim(p_referencia), ''), p_lat, p_lng, p_natureza_id, v_prioridade,
     greatest(coalesce(p_n_vitimas, 1), 0), nullif(trim(p_descricao), ''))
  returning id into v_id;

  perform public._registrar_evento_interno(v_id, null, null, 'criada', now(), p_lat, p_lng, null, p_client_id);
  return jsonb_build_object('ok', true, 'duplicado', false, 'ocorrencia_id', v_id, 'numero', v_numero);
end $$;

-- Central coloca a viatura em serviço (abre o turno sem a guarnição). A guarnição entra
-- depois no mesmo turno pelo app escolhendo a viatura.
create or replace function public.colocar_em_servico(p_viatura_id uuid, p_client_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_vt public.viaturas%rowtype;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  select * into v_vt from public.viaturas where id = p_viatura_id for update;
  if not found or not v_vt.ativa then perform public._erro('E_VIATURA_NAO_ENCONTRADA'); end if;
  if v_vt.situacao <> 'fora_de_servico' then perform public._erro('E_VIATURA_JA_EM_SERVICO'); end if;
  if not exists (select 1 from public.turnos where viatura_id = p_viatura_id and fim is null) then
    insert into public.turnos (viatura_id, aberto_por, usuarios, equipe) values (p_viatura_id, auth.uid(), '{}', '[]');
  end if;
  update public.viaturas set situacao = 'disponivel', motivo_indisponivel = null where id = p_viatura_id;
  perform public._registrar_evento_interno(null, p_viatura_id, null, 'turno_aberto', now(), null, null,
                                           'Colocada em serviço pela central', p_client_id, jsonb_build_object('pela_central', true));
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

-- Central tira a viatura de serviço (fecha o turno). Não pode estar em ocorrência.
create or replace function public.retirar_de_servico(p_viatura_id uuid, p_motivo text default null, p_client_id text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_vt public.viaturas%rowtype;
begin
  perform public._exigir_central();
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  select * into v_vt from public.viaturas where id = p_viatura_id for update;
  if not found then perform public._erro('E_VIATURA_NAO_ENCONTRADA'); end if;
  if v_vt.situacao not in ('disponivel','indisponivel') then perform public._erro('E_VIATURA_EM_OCORRENCIA'); end if;
  update public.turnos set fim = now() where viatura_id = p_viatura_id and fim is null;
  update public.viaturas set situacao = 'fora_de_servico', motivo_indisponivel = null where id = p_viatura_id;
  perform public._registrar_evento_interno(null, p_viatura_id, null, 'turno_encerrado', now(), null, null,
                                           coalesce(nullif(trim(p_motivo), ''), 'Retirada de serviço pela central'), p_client_id,
                                           jsonb_build_object('pela_central', true));
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

-- Permissões das funções novas/alteradas
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as assinatura
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('criar_ocorrencia','colocar_em_servico','retirar_de_servico')
  loop
    execute format('revoke execute on function %s from public, anon', f.assinatura);
    execute format('grant execute on function %s to authenticated', f.assinatura);
  end loop;
end $$;


-- >>> 004_cancelamento.sql
-- =====================================================================
-- Despacho COBOM — migração 004: cancelamento pela central ou pela guarnição a caminho
-- Idempotente. Rode este arquivo no SQL Editor (ou o schema.sql inteiro de novo).
-- =====================================================================

-- Versão antiga (3 parâmetros) sai; a nova aceita hora/posição do aparelho (fila sem internet)
drop function if exists public.cancelar_ocorrencia(uuid, text, text);

create or replace function public.cancelar_ocorrencia(
  p_ocorrencia_id uuid, p_motivo text, p_client_id text,
  p_em timestamptz default null, p_lat double precision default null, p_lng double precision default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ocorrencias%rowtype;
  v_desp public.despachos%rowtype;
  v_em timestamptz := public._hora_aparelho(p_em);
begin
  if auth.uid() is null then perform public._erro('E_NAO_AUTENTICADO'); end if;
  if public._travar_toque(p_client_id) then
    return jsonb_build_object('ok', true, 'duplicado', true);
  end if;
  if coalesce(trim(p_motivo), '') = '' then perform public._erro('E_MOTIVO_OBRIGATORIO'); end if;

  select * into v_oc from public.ocorrencias where id = p_ocorrencia_id for update;
  if not found then perform public._erro('E_OCORRENCIA_NAO_ENCONTRADA'); end if;
  select * into v_desp from public.despachos where ocorrencia_id = p_ocorrencia_id and encerrado_em is null for update;

  -- Central cancela sempre; a guarnição só a ocorrência da própria viatura, enquanto está indo para o local
  if not public.eh_central() then
    if v_desp.id is null or public.minha_viatura() is distinct from v_desp.viatura_id then
      perform public._erro('E_VIATURA_NAO_E_SUA');
    end if;
    if v_oc.situacao not in ('despachada', 'a_caminho') then
      perform public._erro('E_PASSAGEM_NAO_PERMITIDA');
    end if;
  end if;

  if public.proxima_situacao(v_oc.situacao, 'cancelada') is null then
    perform public._erro('E_PASSAGEM_NAO_PERMITIDA');
  end if;

  if v_desp.id is not null then
    update public.despachos set encerrado_em = v_em where id = v_desp.id;
    update public.viaturas set situacao = 'disponivel' where id = v_desp.viatura_id;
  end if;

  update public.ocorrencias
     set situacao = 'cancelada', desfecho = 'cancelado', motivo_cancelamento = trim(p_motivo), encerrada_em = v_em
   where id = p_ocorrencia_id;

  perform public._registrar_evento_interno(p_ocorrencia_id, v_desp.viatura_id, v_desp.id, 'cancelada', v_em,
                                           p_lat, p_lng, trim(p_motivo), p_client_id,
                                           jsonb_build_object('pela_central', public.eh_central()));
  return jsonb_build_object('ok', true, 'duplicado', false);
end $$;

revoke execute on function public.cancelar_ocorrencia(uuid, text, text, timestamptz, double precision, double precision) from public, anon;
grant execute on function public.cancelar_ocorrencia(uuid, text, text, timestamptz, double precision, double precision) to authenticated;

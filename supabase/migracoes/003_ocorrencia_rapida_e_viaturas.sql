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

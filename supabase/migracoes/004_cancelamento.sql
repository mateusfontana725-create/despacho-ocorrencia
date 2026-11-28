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

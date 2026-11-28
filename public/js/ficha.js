// Ficha da ocorrência para imprimir / salvar em PDF (Ctrl+P → Salvar como PDF).
/* global L */
import { exigirLogin, esc, dataHora, hora, avisoErro } from './supa.js';
import { PRIORIDADES, SITUACOES_OCORRENCIA, DESFECHOS, TIPOS_EVENTO, formatarDuracao } from './regras.js';

const { sb, usuario } = await exigirLogin();
const id = new URLSearchParams(location.search).get('id');
const ficha = document.getElementById('ficha');

const TEMPOS = [
  ['seg_atendimento', 'Tempo de atendimento'], ['seg_ate_despacho', 'Tempo até o despacho'], ['seg_aceite', 'Tempo de aceite'],
  ['seg_deslocamento', 'Tempo de deslocamento'], ['seg_resposta_total', 'Tempo-resposta total'], ['seg_no_local', 'Tempo no local'],
  ['seg_transporte', 'Transporte'], ['seg_retencao_hospital', 'Retenção no hospital'], ['seg_ciclo_viatura', 'Ciclo da viatura'],
];

try {
  const [o, ev, ds, t] = await Promise.all([
    sb.from('ocorrencias').select('*, naturezas(nome), hospitais(nome, lat, lng)').eq('id', id).maybeSingle(),
    sb.from('eventos_ocorrencia').select('*').eq('ocorrencia_id', id).order('em'),
    sb.from('despachos').select('*, viaturas(prefixo, tipo)').eq('ocorrencia_id', id).order('enviado_em'),
    sb.from('v_tempos_ocorrencia').select('*').eq('ocorrencia_id', id).maybeSingle(),
  ]);
  for (const r of [o, ev, ds, t]) if (r.error) throw r.error;
  if (!o.data) throw new Error('Ocorrência não encontrada ou sem permissão.');
  const oc = o.data;
  const prefixo = (vid) => ds.data.find((d) => d.viatura_id === vid)?.viaturas?.prefixo || '';
  document.title = `Ficha ${oc.numero} — COBOM`;

  ficha.innerHTML = `
    <header>
      <div><h1>Ficha da ocorrência ${esc(oc.numero)}</h1>
        <div class="suave">COBOM — Despacho de ambulâncias e viaturas</div></div>
      <div class="nao-imprimir" style="display:flex;gap:.5rem"><button class="botao" onclick="print()">Imprimir / PDF</button></div>
    </header>
    <section><h2>Dados</h2><dl>
      <dt>Situação</dt><dd>${esc(SITUACOES_OCORRENCIA[oc.situacao]?.rotulo)}</dd>
      <dt>Natureza</dt><dd>${esc(oc.naturezas?.nome || '—')}</dd>
      <dt>Prioridade</dt><dd>${esc(PRIORIDADES[oc.prioridade]?.rotulo)}</dd>
      <dt>Criada em</dt><dd>${dataHora(oc.criada_em)}</dd>
      <dt>Endereço</dt><dd>${esc(oc.endereco)}${oc.referencia ? ` — Ref.: ${esc(oc.referencia)}` : ''}</dd>
      <dt>Coordenada</dt><dd>${oc.lat.toFixed(6)}, ${oc.lng.toFixed(6)}</dd>
      <dt>Solicitante</dt><dd>${esc(oc.solicitante_nome || '—')} ${esc(oc.solicitante_telefone || '')}</dd>
      <dt>Nº de vítimas</dt><dd>${oc.n_vitimas}</dd>
      <dt>Relato</dt><dd>${esc(oc.descricao || '—')}</dd>
      <dt>Desfecho</dt><dd>${esc(DESFECHOS[oc.desfecho]?.rotulo || '—')}${oc.hospitais?.nome ? ' → ' + esc(oc.hospitais.nome) : ''}</dd>
      ${oc.observacao_desfecho ? `<dt>Observação</dt><dd>${esc(oc.observacao_desfecho)}</dd>` : ''}
      ${oc.motivo_cancelamento ? `<dt>Motivo do cancelamento</dt><dd>${esc(oc.motivo_cancelamento)}</dd>` : ''}
      <dt>Encerrada em</dt><dd>${dataHora(oc.encerrada_em)}</dd>
    </dl></section>
    <section><h2>Trajeto da viatura (posições gravadas nos toques)</h2><div class="mapa-ficha" id="mapa-ficha"></div></section>
    <section><h2>Despachos</h2><table><thead><tr><th>Viatura</th><th>Enviado</th><th>Aceito</th><th>Recusado</th><th>Motivo</th><th>Encerrado</th></tr></thead><tbody>
      ${ds.data.map((d) => `<tr><td>${esc(d.viaturas?.prefixo || '')}</td><td>${hora(d.enviado_em)}</td><td>${hora(d.aceito_em)}</td><td>${hora(d.recusado_em)}</td><td>${esc(d.motivo_recusa || '')}</td><td>${hora(d.encerrado_em)}</td></tr>`).join('') || '<tr><td colspan="6">—</td></tr>'}
    </tbody></table></section>
    <section><h2>Tempos</h2><dl>${TEMPOS.map(([k, r]) => `<dt>${r}</dt><dd>${formatarDuracao(t.data?.[k])}</dd>`).join('')}</dl></section>
    <section><h2>Linha do tempo</h2><table><thead><tr><th>Hora do toque</th><th>Evento</th><th>Viatura</th><th>Observação</th></tr></thead><tbody>
      ${ev.data.map((e) => `<tr><td>${dataHora(e.em)}${new Date(e.recebido_em) - new Date(e.em) > 60000 ? `<br><span class="atrasado">enviado atrasado (recebido ${hora(e.recebido_em)})</span>` : ''}</td>
        <td>${esc(TIPOS_EVENTO[e.tipo] || e.tipo)}</td><td>${esc(prefixo(e.viatura_id))}</td><td>${esc(e.motivo || '')}</td></tr>`).join('')}
    </tbody></table></section>
    <footer class="suave" style="font-size:.8rem;border-top:1px solid var(--borda);padding-top:.5rem">Gerada em ${dataHora(new Date().toISOString())} por ${esc(usuario.email)}.</footer>`;

  const mapa = L.map('mapa-ficha', { zoomControl: false, attributionControl: true });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(mapa);
  const pontos = [[oc.lat, oc.lng]];
  L.circleMarker([oc.lat, oc.lng], { radius: 9, color: '#d32f2f', fillOpacity: 0.9 }).bindTooltip('Local da ocorrência', { permanent: true }).addTo(mapa);
  const trajeto = ev.data.filter((e) => e.lat != null && e.viatura_id).map((e) => ({ p: [e.lat, e.lng], e }));
  trajeto.forEach(({ p, e }) => { L.circleMarker(p, { radius: 6, color: '#1565c0', fillOpacity: 0.9 }).bindTooltip(`${TIPOS_EVENTO[e.tipo]} ${hora(e.em)}`).addTo(mapa); pontos.push(p); });
  if (trajeto.length > 1) L.polyline(trajeto.map((x) => x.p), { color: '#1565c0', weight: 3 }).addTo(mapa);
  if (oc.hospitais?.lat != null) { L.circleMarker([oc.hospitais.lat, oc.hospitais.lng], { radius: 8, color: '#00838f', fillOpacity: 0.9 }).bindTooltip(oc.hospitais.nome).addTo(mapa); pontos.push([oc.hospitais.lat, oc.hospitais.lng]); }
  if (pontos.length > 1) mapa.fitBounds(pontos, { padding: [30, 30], maxZoom: 16 }); else mapa.setView(pontos[0], 16);
} catch (e) {
  ficha.innerHTML = `<p>Não foi possível abrir a ficha: ${esc(e.message)}</p>`;
  avisoErro(e);
}

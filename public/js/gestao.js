// Endereço antigo /gestao: a gestão agora fica dentro da Central, no menu lateral do mapa.
// Converte os atalhos antigos (/gestao#viaturas, #bases…) para o módulo equivalente na Central.
(function () {
  const antigo = (location.hash || '').slice(1);
  const mapa = {
    viaturas: 'cadastro-viaturas', bases: 'cadastro-bases', hospitais: 'cadastro-hospitais', naturezas: 'cadastro-naturezas',
    usuarios: 'usuarios', indicadores: 'indicadores', ocorrencias: 'historico', auditoria: 'auditoria',
  };
  location.replace('/central#' + (mapa[antigo] || 'cadastro-viaturas'));
}());

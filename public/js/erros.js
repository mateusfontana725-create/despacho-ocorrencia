// Códigos de erro das RPCs -> mensagens em português
export const MENSAGENS = {
  E_NAO_AUTENTICADO: 'Sua sessão expirou. Entre de novo.',
  E_SEM_PERMISSAO: 'Seu usuário não tem permissão para isso.',
  E_VIATURA_NAO_E_SUA: 'Esta ocorrência não está com a sua viatura.',
  E_CLIENT_ID_INVALIDO: 'Erro interno: toque sem identificador.',
  E_ENDERECO_OBRIGATORIO: 'Informe o endereço.',
  E_COORDENADA_OBRIGATORIA: 'Marque o local no mapa.',
  E_NATUREZA_INVALIDA: 'Escolha a natureza da ocorrência.',
  E_PRIORIDADE_INVALIDA: 'Prioridade inválida.',
  E_OCORRENCIA_NAO_ENCONTRADA: 'Ocorrência não encontrada.',
  E_OCORRENCIA_JA_DESPACHADA: 'A ocorrência já tem viatura despachada (ou não está mais aberta).',
  E_VIATURA_NAO_ENCONTRADA: 'Viatura não encontrada ou inativa.',
  E_VIATURA_INDISPONIVEL: 'A viatura não está disponível.',
  E_VIATURA_SEM_TURNO: 'A viatura está fora de serviço. Coloque em serviço antes de despachar.',
  E_VIATURA_JA_EM_SERVICO: 'A viatura já está em serviço.',
  E_MOTIVO_OBRIGATORIO: 'Informe o motivo.',
  E_PASSAGEM_NAO_PERMITIDA: 'Essa etapa não é permitida agora (a situação da ocorrência mudou).',
  E_DESPACHO_NAO_ENCONTRADO: 'Despacho não encontrado.',
  E_DESPACHO_JA_RESPONDIDO: 'Este despacho já foi respondido ou cancelado.',
  E_TIPO_EVENTO_INVALIDO: 'Tipo de evento inválido.',
  E_SEM_DESPACHO_ATIVO: 'Não há despacho aceito para esta ocorrência.',
  E_DESFECHO_INVALIDO: 'Escolha um desfecho da lista.',
  E_HOSPITAL_OBRIGATORIO: 'Escolha o hospital de destino.',
  E_JA_EM_OUTRO_TURNO: 'Você já está no turno de outra viatura. Encerre-o primeiro.',
  E_EQUIPE_INVALIDA: 'Equipe inválida.',
  E_SEM_TURNO: 'Você não tem turno aberto.',
  E_VIATURA_EM_OCORRENCIA: 'A viatura está em ocorrência. Termine a ocorrência primeiro.',
  E_SITUACAO_INVALIDA: 'Situação inválida.',
  E_NOME_OBRIGATORIO: 'Informe o nome.',
  E_REGISTRO_NAO_ENCONTRADO: 'Registro não encontrado.',
  E_PREFIXO_OBRIGATORIO: 'Informe o prefixo.',
  E_PREFIXO_DUPLICADO: 'Já existe viatura com esse prefixo.',
  E_TIPO_VIATURA_INVALIDO: 'Tipo de viatura inválido.',
  E_PAPEL_INVALIDO: 'Papel inválido.',
  E_USUARIO_NAO_ENCONTRADO: 'Não existe login com esse e-mail. Crie o usuário primeiro (Supabase > Authentication > Users).',
  E_NAO_PODE_REBAIXAR_A_SI: 'Você não pode tirar o seu próprio papel de gestor.',
};

export function mensagemErro(erro) {
  if (!erro) return 'Erro desconhecido.';
  const texto = erro.message || String(erro);
  const codigo = (texto.match(/E_[A-Z_]+/) || [])[0];
  if (codigo && MENSAGENS[codigo]) return MENSAGENS[codigo];
  if (/Invalid login credentials/i.test(texto)) return 'E-mail ou senha incorretos.';
  if (/Email not confirmed/i.test(texto)) return 'E-mail ainda não confirmado.';
  if (/JWT expired/i.test(texto)) return MENSAGENS.E_NAO_AUTENTICADO;
  if (ehErroDeRede(erro)) return 'Sem conexão com o servidor.';
  return texto;
}

export function ehErroDeRede(erro) {
  if (erro && erro.rede) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const texto = (erro && (erro.message || String(erro))) || '';
  return /Failed to fetch|NetworkError|Load failed|fetch failed|Network request failed/i.test(texto);
}

// Fila sem internet: cada toque vira um item com client_id e a hora real do toque.
// Os itens são enviados em ordem; se a rede cair, para e tenta de novo depois.
// Se o servidor recusar (regra de negócio), o item sai da fila e vira "falha" para mostrar ao usuário.
// O servidor ignora client_id repetido, então reenviar é sempre seguro.

export class ErroDeRede extends Error {
  constructor(mensagem = 'Sem conexão') {
    super(mensagem);
    this.rede = true;
  }
}

const memoria = () => {
  const dados = {};
  return { getItem: (k) => dados[k] ?? null, setItem: (k, v) => { dados[k] = String(v); }, removeItem: (k) => { delete dados[k]; } };
};

export class FilaOffline {
  /**
   * @param {object} op
   * @param {(item) => Promise<any>} op.enviar  envia um item; lança ErroDeRede (ou erro com .rede) se não houver rede
   * @param {Storage} [op.armazenamento]        localStorage no navegador
   * @param {string}  [op.chave]
   * @param {(itens) => void} [op.aoMudar]
   * @param {(item, erro) => void} [op.aoFalhar]
   * @param {(item, resposta) => void} [op.aoEnviar]
   */
  constructor({ enviar, armazenamento, chave = 'despacho_fila_toques', aoMudar, aoFalhar, aoEnviar }) {
    this.enviar = enviar;
    this.armazenamento = armazenamento || memoria();
    this.chave = chave;
    this.aoMudar = aoMudar || (() => {});
    this.aoFalhar = aoFalhar || (() => {});
    this.aoEnviar = aoEnviar || (() => {});
    this.processando = null;
  }

  itens() {
    try {
      const bruto = this.armazenamento.getItem(this.chave);
      const lista = bruto ? JSON.parse(bruto) : [];
      return Array.isArray(lista) ? lista : [];
    } catch {
      return [];
    }
  }

  _gravar(lista) {
    try { this.armazenamento.setItem(this.chave, JSON.stringify(lista)); } catch { /* armazenamento cheio/bloqueado */ }
    this.aoMudar(lista);
  }

  get tamanho() {
    return this.itens().length;
  }

  /** item: { rpc, args, client_id, em, descricao } */
  adicionar(item) {
    if (!item || !item.rpc || !item.client_id) throw new Error('Item da fila precisa de rpc e client_id');
    const lista = this.itens();
    if (lista.some((i) => i.client_id === item.client_id)) return lista; // nunca duplica localmente
    lista.push({ tentativas: 0, criado_em: new Date().toISOString(), ...item });
    this._gravar(lista);
    return lista;
  }

  /** Envia tudo, em ordem. Retorna { enviados, falhas, restantes }. Chamadas simultâneas compartilham o mesmo envio. */
  processar() {
    if (!this.processando) {
      this.processando = this._processar().finally(() => { this.processando = null; });
    }
    return this.processando;
  }

  async _processar() {
    let enviados = 0;
    let falhas = 0;
    for (;;) {
      const lista = this.itens();
      if (!lista.length) break;
      const item = lista[0];
      try {
        const resposta = await this.enviar(item);
        this._gravar(this.itens().filter((i) => i.client_id !== item.client_id));
        enviados++;
        this.aoEnviar(item, resposta);
      } catch (erro) {
        if (erro && erro.rede) {
          const atual = this.itens();
          if (atual[0] && atual[0].client_id === item.client_id) {
            atual[0].tentativas = (atual[0].tentativas || 0) + 1;
            this._gravar(atual);
          }
          break; // sem rede: para e mantém a ordem
        }
        this._gravar(this.itens().filter((i) => i.client_id !== item.client_id));
        falhas++;
        this.aoFalhar(item, erro);
      }
    }
    return { enviados, falhas, restantes: this.itens().length };
  }
}

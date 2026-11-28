# Despacho COBOM

Aplicativo de **despacho de ambulâncias e viaturas** do COBOM: a central cadastra a ocorrência no mapa e despacha a viatura; a guarnição recebe o chamado no tablet ou celular, vê a rota e registra cada etapa com um toque, até o desfecho.

> **Não há rastreio contínuo de GPS.** A posição da viatura só é gravada no momento de cada toque (abrir turno, aceitar, cheguei no local, saí do local, cheguei no hospital). Isso basta para montar o trajeto da ocorrência e para sugerir a viatura mais próxima.

## Fluxo

1. O COBOM recebe a ligação e cadastra a ocorrência (busca o endereço no mapa e arrasta o marcador para corrigir).
2. O COBOM despacha uma viatura (na ocorrência rápida já escolhe a viatura no mesmo formulário). Viatura fora de serviço pode ser colocada em serviço pela central na hora. O app sugere as viaturas disponíveis por tempo de rota, mas **nada é despachado sem confirmação**.
3. A guarnição recebe o chamado com alarme e toca em **Aceitar — QAP** (a central recebe a hora e a posição do aparelho nesse momento, e vê a que distância ele está do local e da base) ou **Recusar** (com motivo). Na recusa, a ocorrência volta para a fila.
4. A guarnição vê a rota e pode abrir no **Google Maps** ou no **Waze**. Ao chegar, toca em **Cheguei no local**.
5. Registra o desfecho: encaminhado ao hospital, atendido no local, recusou atendimento, óbito, sem vítima no local, trote ou cancelado.
6. Se encaminhou: toca em **Cheguei no hospital** e depois em **Liberado**. A viatura volta a ficar disponível.

**Cancelamento:** a central cancela a qualquer momento antes do encerramento (botão **Cancelar** na fila ou **✕ Cancelar ocorrência** no painel), escolhendo um motivo. A guarnição também pode informar o cancelamento enquanto está a caminho ("Ocorrência cancelada — avisar a central"). A viatura volta a ficar disponível e a ocorrência fica registrada como cancelada, com o motivo; nada é apagado.

Sem internet, cada toque vai para uma fila no aparelho, com a hora real do toque, e é enviado em ordem quando a rede volta. O banco ignora toques repetidos (pelo `client_id`).

## Telas

| Tela | Para quem | O que faz |
|---|---|---|
| `/` | todos | Login (e-mail e senha) |
| `/central` | atendente, despachante, gestor | **Console de despacho**: mapa em tela cheia; busca de endereço em destaque (endereço com número, CEP, coordenada ou **link do Google Maps**); painel de ocorrências e viaturas à esquerda; painel de contexto à direita (novo atendimento → confere o ponto → escolhe a viatura pela mais rápida → **Despachar**); rota da viatura até o local no mapa; guarnição vinculada a cada viatura; etapas da ocorrência; aceite com QAP; cancelamento; registro via rádio |
| `/guarnicao` | guarnição (e gestor) | Turno e equipe, disponível/indisponível, chamado com alarme, rota, botões de cada etapa, desfecho, fila sem internet |
| (dentro da Central) | gestor (cadastros, usuários, auditoria); todos da central (histórico, indicadores) | **Menu lateral do mapa**: Histórico, Indicadores, Cadastros (viaturas, bases, hospitais, naturezas), Usuários e Auditoria abrem por cima do mapa, sem sair do app. O endereço antigo `/gestao` redireciona para cá. |
| `/ficha?id=…` | central | Ficha da ocorrência para imprimir ou salvar em PDF (dados, trajeto no mapa, despachos, tempos, linha do tempo) |

## Estrutura

```
public/            páginas estáticas (HTML/CSS/JS, sem build)
  js/regras.js     situações, transições, sugestão, tempos (puro, testado)
  js/fila.js       fila sem internet (pura, testada)
  js/central.js, guarnicao.js, gestao.js, ficha.js
api/               funções da Vercel (Node)
  config.js        entrega ao navegador a URL e a chave pública do Supabase
  geocodificar.js  busca de endereço (Nominatim por padrão; Mapbox ou Google por variável)
  rota.js          rota de carro (OSRM)
  usuarios.js      gestor cria login + papel (opcional; precisa da service role)
lib/               código compartilhado das funções
supabase/
  migracoes/       001_inicial.sql (tabelas, RPCs, RLS), 002_dados_iniciais.sql (naturezas)
  schema.sql       as migrações juntas num arquivo só (npm run schema)
testes/            node --test: regras, fila e schema num Postgres real (PGlite)
```

## Como colocar no ar

### 1. Supabase (projeto novo)

1. Em <https://supabase.com/dashboard> crie um **projeto novo** (o banco começa vazio).
2. Abra **SQL Editor → New query**, cole o conteúdo de [`supabase/schema.sql`](supabase/schema.sql) e clique em **Run**. Pode rodar de novo quando quiser: o script não quebra nada que já existe.
3. Em **Authentication → Users → Add user → Create new user**, crie o seu login com e-mail e senha e marque **Auto Confirm User**.
4. Torne esse login o primeiro gestor. No SQL Editor, troque o e-mail e rode:

   ```sql
   insert into public.usuarios_papeis (usuario_id, nome, email, papel)
   select id, 'Seu Nome', email, 'gestor' from auth.users where email = 'seu@email.com'
   on conflict (usuario_id) do update set papel = 'gestor', ativo = true;
   ```

5. Em **Project Settings → Data API**, copie a **Project URL**. Em **Project Settings → API Keys**, copie a **Publishable key** (`sb_publishable_…`) e, se for criar logins pela tela de gestão, a **Secret key** (`sb_secret_…`). As chaves legadas `anon` e `service_role` (`eyJ…`) também funcionam.
6. Opcional: em **Authentication → Sign In / Providers**, desligue **Allow new users to sign up**. Assim só o gestor cria contas.

O Realtime já fica ligado pelo script (as tabelas entram na publicação `supabase_realtime`).

### 2. Vercel

Importe este repositório na Vercel (Framework Preset: **Other**, sem comando de build). Em **Settings → Environment Variables**, cadastre:

| Variável | Obrigatória | Valor |
|---|---|---|
| `SUPABASE_URL` | sim | Project URL do Supabase |
| `SUPABASE_ANON_KEY` | sim | Publishable key (`sb_publishable_…`) ou anon legada (`eyJ…`) |
| `SUPABASE_SERVICE_ROLE_KEY` | não | Secret key (`sb_secret_…`) ou service_role legada (`eyJ…`). Só se quiser criar logins pela tela de gestão. **É secreta:** nunca vai para o navegador nem para o git |
| `MAPA_CENTRO` | não | centro inicial do mapa, `lat,lng` (padrão Curitiba: `-25.4284,-49.2733`) |
| `MAPA_ZOOM` | não | zoom inicial (padrão `12`) |
| `ALERTA_ACEITE_SEG` | não | segundos até alertar despacho sem aceite (padrão `120`) |
| `GEOCODER_PROVIDER` | não | `osm` (padrão, gratuito: OpenStreetMap; o número da casa muitas vezes não existe no mapa e vem como “nº aproximado”), `google` (número exato; recomendado para produção) ou `mapbox` |
| `GEOCODER_API_KEY` | só com mapbox ou google | chave do provedor |
| `GEOCODER_VIEWBOX` | não | área preferida na busca (padrão: Paraná `-54.62,-22.51,-48.02,-26.72`) |
| `GEOCODER_RAIO_KM` | não | resultados até essa distância do `MAPA_CENTRO` vêm primeiro (padrão `150`) |
| `NOMINATIM_EMAIL` | não | e-mail de contato pedido pela política do Nominatim |
| `ROTA_URL` | não | servidor OSRM (padrão: o público, só para testes) |

Depois de salvar as variáveis, faça um **Redeploy**.

### 3. Primeiros cadastros (Central → menu lateral → Cadastros)

1. **Bases** e **Hospitais**, com coordenada. O botão “Buscar coordenada pelo endereço” preenche a coordenada.
2. **Viaturas**: prefixo (USA-01, USB-03…), tipo e base.
3. **Naturezas**: já vêm 16 prontas; edite à vontade.
4. **Usuários**: crie o login no Supabase (ou direto na gestão, se configurou a service role) e defina o papel: atendente, despachante, guarnição ou gestor. A guarnição pode ter um login por pessoa ou um login por viatura.

## Roteiro de teste manual

Use duas janelas: o computador com a central e o celular (ou uma janela anônima) com a guarnição.

1. **Guarnição:** entre, escolha a viatura, informe a equipe e toque em **Abrir turno**. Na central, a viatura aparece como *Disponível*.
2. **Central:** clique em **+ Novo atendimento** (ou F2), busque um endereço, arraste o marcador, escolha a natureza e clique em **Criar ocorrência**.
3. **Central:** na ocorrência, veja as viaturas sugeridas e clique em **Despachar**.
4. **Guarnição:** o alarme toca. Teste **Recusar** e confirme que a central é avisada e a ocorrência volta para a fila. Despache de novo e toque em **Aceitar**.
5. **Guarnição:** veja a rota, abra no Google Maps ou no Waze e toque em **Cheguei no local**.
6. **Guarnição:** registre **Encaminhado ao hospital** e escolha o hospital. Depois toque em **Cheguei no hospital** e em **Liberado**.
7. **Sem internet:** com o celular em modo avião, toque numa etapa. Aparece “toque guardado”. Volte a rede e o toque é enviado, com a hora real.
8. **Central:** abra **Ficha / PDF** da ocorrência. **Gestão → Indicadores** mostra os tempos.
9. Deixe um despacho sem aceite por 2 minutos: a central apita e destaca a ocorrência.

## Busca de endereço

**Arquitetura escolhida** (custo, limite e manutenção):

| Caminho | Precisão do número | Custo | Precisa de chave |
|---|---|---|---|
| **Link do Google Maps colado na busca** (Compartilhar → Copiar link) | exata (pino do Google) | grátis | não |
| **Google Places + Geocoding** (`GEOCODER_PROVIDER=google`) | exata, com sugestões enquanto digita | cota gratuita mensal; depois pago por uso; sessão de busca reduz o custo | sim (só no servidor) |
| OpenStreetMap (padrão gratuito) | rua certa; número muitas vezes aproximado | grátis | não |
| CEP (BrasilAPI/ViaCEP) e coordenada | rua do CEP / exata | grátis | não |

Abrir o Google Maps e ele devolver o local automaticamente para outro site não é possível (o Google não oferece esse retorno); por isso o caminho gratuito e exato é colar o link compartilhado. O servidor segue o link curto (`maps.app.goo.gl`) e lê a coordenada do pino.

### Como usar

A busca no topo da Central aceita:
- **endereço com número**: `Rua XV de Novembro, 500` ou `Av Sete de Setembro 2775 Curitiba`;
- **CEP**: `80020-320` (consulta os Correios pela BrasilAPI/ViaCEP);
- **coordenada**: `-25.4305, -49.2699`;
- **nome de lugar**: `Shopping Mueller`, `Hospital Cajuru`.

Resultados da região do COBOM (até `GEOCODER_RAIO_KM` do centro do mapa) vêm primeiro. No modo gratuito (`osm`), quando o número não existe no mapa, o resultado aparece com o selo **nº aproximado**: a gota fica na rua, o número digitado vai no texto do endereço e o atendente arrasta a gota até o ponto exato. Para número exato, igual ao Google Maps, ligue a busca do Google:

1. Em <https://console.cloud.google.com>, crie um projeto e ative o faturamento (o Google pede cartão e oferece uma cota gratuita mensal; confira o limite atual no painel de faturamento).
2. Em **APIs e serviços → Biblioteca**, ative a **Geocoding API** e a **Places API (New)**.
3. Em **APIs e serviços → Credenciais → Criar credenciais → Chave de API**. Em “Restrições de API”, deixe só essas duas.
4. Na Vercel, cadastre `GEOCODER_PROVIDER` = `google` e `GEOCODER_API_KEY` = a chave, e faça Redeploy.

Com o Google ligado, a busca mostra sugestões enquanto você digita e marca **nº exato** quando o número existe. A chave fica só no servidor (função `/api/geocodificar`), nunca no navegador.

Sem o Google, use o botão **Conferir no Google Maps** do formulário: se o ponto estiver diferente, clique com o botão direito no local certo no Google Maps, copie a coordenada e cole na busca do app.

## Segurança

- RLS ligado em **todas** as tabelas. O navegador só lê o que o papel permite. A guarnição só vê a ocorrência despachada para a própria viatura.
- Nenhum `insert`, `update` ou `delete` direto do aparelho: toda escrita passa por RPC `SECURITY DEFINER` com `search_path` fixo e checagem de papel (`criar_ocorrencia`, `despachar`, `responder_despacho`, `registrar_evento`, `encerrar_ocorrencia`, `cancelar_ocorrencia`, `abrir_turno`, `encerrar_turno`, `definir_situacao_viatura`, `salvar_*`, `definir_papel`).
- As passagens de situação são conferidas no banco (`proxima_situacao`). Por exemplo, não dá para ir de “despachada” direto para “no hospital”.
- Trava por `client_id` com `pg_advisory_xact_lock`: o mesmo toque reenviado nunca duplica.
- Nada é apagado: o cancelamento guarda o motivo. A auditoria registra quem fez o quê, com a hora do aparelho e a hora do servidor.
- Erros das RPCs têm código próprio (`E_…`), traduzido para português em `public/js/erros.js`.

## Desenvolvimento

```bash
npm install
npm test        # regras, fila e schema num Postgres real (PGlite)
npm run schema  # remonta supabase/schema.sql a partir das migrações
npm run dev     # servidor local em http://localhost:3000 (lê o .env; veja .env.exemplo)
```

### Atualizar um banco que já existe

Se você já rodou o `schema.sql` antes, rode no SQL Editor só as migrações novas, em ordem (ex.: `003_ocorrencia_rapida_e_viaturas.sql`, `004_cancelamento.sql`) ou o `schema.sql` inteiro de novo. Os dois caminhos funcionam e não apagam dados.

Para mudar o banco, crie `supabase/migracoes/003_….sql` (idempotente), rode `npm run schema` e rode o novo trecho no SQL Editor.

## Decisões tomadas (das “decisões em aberto” do documento)

- **Login:** individual, por e-mail. Um login por viatura também funciona; vários aparelhos podem entrar no mesmo turno.
- **Prioridade:** por cor (vermelha, amarela, verde), com valor padrão vindo da natureza.
- **Desfechos:** lista fechada de 7. Só “Encaminhado ao hospital” exige hospital e passa pelas etapas de hospital.
- **Paciente (LGPD):** o app não guarda nome, idade nem queixa do paciente. Guarda só o relato livre e o telefone do solicitante, e a guarnição vê apenas a ocorrência da própria viatura.
- **Central pode registrar via rádio** (aceite, chegada, desfecho…) quando a guarnição não consegue tocar no app. Fica registrado quem fez.
- **Uma viatura por ocorrência** (MVP). Várias viaturas na mesma ocorrência ficam para a próxima etapa, sem refazer o banco.

## Próximos passos sugeridos

- Várias viaturas na mesma ocorrência; juntar ocorrências duplicadas.
- Mensagens entre a central e a guarnição.
- Cadastro por voz com IA (o atendente sempre confere antes de salvar).
- App Android (WebView da guarnição) para alarme com a tela bloqueada.
- Arquivamento de ocorrências antigas; relatório do turno em PDF.

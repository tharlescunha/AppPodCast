# AppPodCast — Design

Data: 2026-11-27 · Status: rascunho para aprovação

## 1. Intenção e o porquê

O dono estuda vários assuntos (faculdade, trabalho) e aprende melhor ouvindo no trajeto. Todo dia que quiser, ele pede a uma IA para gerar um "podcast" (áudio) sobre um tema, sobe esse áudio num painel no computador e, no celular, ouve num player estilo Spotify: o app lembra onde parou, o que já ouviu e o que falta, conecta no som do carro e continua de onde parou em qualquer aparelho.

É um sistema **pessoal**, self-hosted, rodando em Docker num servidor em casa, exposto à internet por um **túnel da Cloudflare já existente** (o dono já tem o túnel).

Sucesso = subir 5 áudios em 2 minutos de manhã, abrir o PWA no carro, dar play e nunca perder a posição.

## 2. Objetivos

- Painel web (computador) para subir **muitos** áudios, com título, descrição, tema, capa e notas.
- PWA instalável no celular com player completo: play/pause, ±15 s, anterior/próximo, velocidade, repetir, timer de sono, fila por tema, controles na tela de bloqueio e no som do carro (Media Session).
- Progresso salvo e sincronizado: posição, ouvido/não ouvido, "continuar ouvindo".
- Download offline de episódios no PWA (ouvir sem sinal).
- Robusto: dados em Postgres, arquivos em volume persistente, migrações automáticas, healthchecks, backup documentado, testes nos pontos críticos.
- Tudo sobe com `docker compose up -d`.

## 3. Não objetivos

- Multiusuário, cadastro público, compartilhamento com terceiros.
- Gerar áudio/texto com IA dentro do app (o dono gera fora e sobe).
- Apps nativos (iOS/Android), vídeo, comentários, social.
- Feed RSS para outros apps de podcast (possível evolução futura; o modelo de dados não deve impedir).

## 4. Anti-objetivos (falha mesmo que "funcione")

- Perder a posição de reprodução ou marcar ouvido/não ouvido errado.
- Áudio que não permite arrastar a barra de tempo (falta de suporte a HTTP Range) — quebra no iPhone e no carro.
- Qualquer conteúdo acessível sem login via túnel público.
- App que exige internet a cada toque quando o episódio já foi baixado.
- Upload que trava o navegador ou estoura memória do servidor com arquivos grandes.

## 5. Restrições

- Docker / Docker Compose, tudo local; sem serviços de nuvem além do túnel Cloudflare existente.
- Acesso externo só via túnel Cloudflare (HTTPS). Limite de ~100 MB por requisição no plano gratuito: os áudios do dono costumam passar disso, então o upload é em partes. O painel também funciona pelo endereço local de casa.
- Usuário único; interface em português do Brasil.
- Navegador alvo: Safari/iOS e Chrome/Android instalados como PWA (iOS exige "Adicionar à Tela de Início").

## 6. Abordagens consideradas

1. **Um app só + SQLite** (1 container): mais simples, backup = copiar pasta. Descartada: o dono pediu algo robusto, com API, painel e PWA separados.
2. **App único + Postgres** (2 containers). Descartada pelo mesmo motivo (frontends acoplados).
3. **API + painel + PWA separados, Postgres, um gateway na frente** (escolhida pelo dono). Mais peças, mas cada uma evolui sozinha, e o gateway deixa tudo num único endereço (um só túnel, cookie de login compartilhado, sem CORS).

Decisão: opção 3. Postgres é escolha minha (ligada ao pedido de robustez), não algo que o dono discutiu.

## 7. Arquitetura

```
Celular/Computador ──HTTPS──> Cloudflare Tunnel ──> gateway (nginx :80)
                                                     ├─ /api/*    → api (Fastify)
                                                     ├─ /admin/*  → admin (estático)
                                                     └─ /*        → pwa (estático)
api ──> postgres   (volume pgdata)
api ──> /data/media (volume: áudios e capas)
```

Containers (Docker Compose): `gateway`, `api`, `admin`, `pwa`, `postgres`, e opcionalmente `cloudflared` (profile desligado por padrão, já que o dono já tem túnel; o túnel pode apontar para `gateway:80`). Todos com `restart: unless-stopped` e healthcheck. Um único hostname (ex.: `podcast.dominio.com`).

Monorepo (npm workspaces): `apps/api`, `apps/admin`, `apps/pwa`, `packages/shared` (tipos e schemas Zod compartilhados).

Stack (minhas escolhas): TypeScript em tudo; API em Fastify; painel e PWA em React + Vite; PWA com service worker (vite-plugin-pwa/Workbox); ffmpeg/ffprobe na imagem da API; sharp para capas.

## 8. Modelo de dados (Postgres)

- `user`: id, email/usuário, senha (hash argon2). Um único registro, criado a partir de variáveis de ambiente no primeiro start.
- `topic` (tema/coleção, como um "show" ou playlist): id, nome, descrição, capa, criado_em.
- `episode`: id, topic_id (opcional), título, descrição, notas (texto longo/roteiro, opcional), arquivo_audio (caminho), mime, tamanho_bytes, duracao_segundos, capa (opcional, herda do tema), ordem dentro do tema, publicado (rascunho/publicado), criado_em.
- `playback_progress`: episode_id, posicao_segundos, concluido, ultima_reproducao_em, vezes_ouvido, atualizado_em (usado para resolver conflitos entre aparelhos).

Estados de episódio para o ouvinte: **não ouvido** (sem progresso), **em andamento** (progresso > 0 e não concluído), **ouvido** (concluído: terminou ou chegou a ≥ 95%). O ouvinte pode marcar manualmente como ouvido/não ouvido.

## 9. API (resumo)

Autenticação por cookie de sessão httpOnly + SameSite, validade longa (ex.: 90 dias) para o celular; limite de tentativas no login; rotas de escrita exigem login.

- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- Temas: CRUD, upload de capa
- Episódios: CRUD, upload (multipart em streaming direto para disco, sem carregar em memória), upload de capa, reordenar
- `GET /api/episodes/:id/audio` — streaming com **Range**, `ETag`, `Accept-Ranges`, `Cache-Control` adequado
- `GET /api/episodes?status=...&topic=...&q=...` — listagem com filtros (não ouvidos, em andamento, ouvidos) e busca
- `GET /api/home` — "continuar ouvindo", novos, por tema
- `PUT /api/progress/:episodeId` — grava posição; resolve conflito pelo `atualizado_em` mais recente
- Imagens de capa em vários tamanhos (webp) geradas no upload
- `GET /api/health`
- Validação com Zod, erros padronizados, logs estruturados (pino), migrações aplicadas no start.

Upload em partes e retomável: iniciar upload (devolve id e tamanho da parte), enviar cada parte (idempotente, com número da parte), consultar partes já recebidas, concluir (junta as partes, valida o tipo e lê a duração com ffprobe). Partes ficam em disco temporário e são limpas se o upload for abandonado. Áudio final em `/data/media/audio/<id>.<ext>`. WAV/FLAC passam pelo worker de conversão (ver seção 16). Estados do episódio: enviando, processando, rascunho, publicado, erro.

## 10. Painel administrativo (computador)

- Login.
- **Upload em lote**: arrastar vários arquivos de uma vez; cada um vira um rascunho com título tirado do nome do arquivo; barra de progresso por arquivo; fila que continua se um falhar.
- Edição do episódio: título, descrição (texto com Markdown simples), tema, capa, notas/roteiro, publicar/despublicar.
- Lista de episódios com busca, filtro por tema e status, ações rápidas.
- Temas: criar/editar/reordenar, capa. Capa padrão gerada (gradiente + iniciais) quando não houver imagem.
- Exclusão com confirmação (remove também o arquivo).
- Visão geral: total de episódios, horas de conteúdo, espaço usado, % ouvido.

## 11. PWA do celular

- Visual escuro estilo Spotify, otimizado para uma mão e para uso no carro (botões grandes).
- Telas: Início (continuar ouvindo, novos, temas), Biblioteca (filtros Todos / Não ouvidos / Em andamento / Ouvidos, busca), Tema, Episódio (descrição e notas), Player (tela cheia + mini-player persistente), Downloads, Ajustes.
- Player: play/pause, ±15 s, anterior/próximo, velocidade (0,75–2×), repetir (episódio / tema), reproduzir próximo automaticamente, timer de sono, arrastar a barra.
- **Media Session API**: título, tema e capa na tela de bloqueio e no som do carro; botões físicos/volante funcionam.
- **Progresso**: salvo localmente a cada poucos segundos (IndexedDB) e enviado à API (com debounce, e também em pausa, fim, troca de aba e antes de fechar). Offline: guarda numa fila e sincroniza ao reconectar. Ao abrir, vale o progresso mais recente entre local e servidor.
- **Offline**: casca do app em cache; download manual de episódios (e "baixar tema inteiro") em Cache Storage; o service worker precisa atender requisições Range a partir do cache; tela para ver espaço usado e apagar downloads.
- Instalável (manifest, ícones, tela de abertura).

## 12. Segurança

- Tudo atrás de login, inclusive o áudio (o `<audio>` envia o cookie por ser mesmo domínio).
- Senha com argon2; limite de tentativas; cookies `Secure` (HTTPS pelo túnel).
- Arquivos fora da pasta pública; só a API serve mídia.
- Segredos em `.env` (nunca no repositório); `.env.example` fornecido.
- Opcional e fora do escopo: camada extra com Cloudflare Access.

## 13. Operação

- `docker-compose.yml` + `.env.example` + README curto (subir, apontar o túnel para o gateway, criar o usuário, instalar o PWA).
- Volumes nomeados: `pgdata`, `media`.
- Backup documentado e com script: `pg_dump` + cópia da pasta de mídia.
- Atualizar = `git pull` / rebuild + `docker compose up -d`; migrações automáticas.

## 14. Testes

- API: testes de integração (login, upload, Range, progresso e resolução de conflito, filtros de status) contra Postgres de teste.
- PWA: testes da lógica de sincronização de progresso (fila offline, conflito).
- Teste ponta a ponta de fumaça (Playwright): subir áudio no painel → abrir no PWA → tocar → retomar.

## 15. Riscos conhecidos

- **iOS e armazenamento offline**: o Safari pode limpar caches de apps pouco usados; o PWA deve detectar download ausente e avisar/rebaixar.
- **Range em service worker**: Safari é exigente; precisa de teste em aparelho real.
- **Limite de ~100 MB do túnel**: resolvido com upload em partes de ~20 MB; precisa de teste real de upload de um arquivo grande pelo túnel.
- **Conversão de WAV**: arquivos grandes consomem CPU do servidor de casa; o worker processa um por vez.
- **Navegador em segundo plano**: o áudio continua com `<audio>` + Media Session, mas deve ser validado em iPhone e Android reais.

## 16. Decisões tomadas por mim após a revisão (o dono ainda não as viu)

- **Painel na rede local**: o endereço local (`http://IP-do-servidor`) é outra origem, com login e sessão próprios. O cookie só recebe `Secure` quando a requisição chegou por HTTPS (cabeçalho `X-Forwarded-Proto` do gateway).
- **Tamanho dos áudios (resposta do dono)**: os arquivos costumam passar de 100 MB. Por isso o upload é **em partes e retomável** (partes de ~20 MB, abaixo do limite do túnel): funciona pelo túnel e pela rede local, e se a conexão cair o painel continua de onde parou. O limite de corpo do nginx e os tempos limite são ajustados para isso. Tamanho máximo por arquivo: 2 GB (minha escolha).
- **WAV e formatos grandes**: aceitos (mp3, m4a/aac, ogg, wav, flac). WAV/FLAC são convertidos no servidor para m4a (AAC ~128 kbps) por um worker em segundo plano; o episódio fica em estado "processando" (invisível no PWA, visível no painel com status), o original é apagado após a conversão bem-sucedida e mantido, com status "erro", se a conversão falhar (o painel permite tentar de novo ou apagar). Mp3/m4a/ogg são usados como estão. Escolha minha.
- **Offline**: episódio baixado é guardado por id + versão do arquivo (ETag). Se o áudio for trocado, o download antigo é invalidado; se o episódio for apagado, o download some na próxima sincronização. Sem limite fixo de espaço, mas a tela Downloads mostra o uso. Se o iOS limpar um download, o app marca "baixar de novo" e pergunta antes de rebaixar (não gasta dados sozinho).
- **Conflito de progresso**: o cliente envia posição e o instante em que foi gravada; o servidor limita instantes no futuro ao "agora" e aceita só se for mais novo que o gravado. "Concluído" é persistente: uma posição menor enviada depois não desfaz. Marcar "não ouvido" manualmente é uma ação explícita que zera o progresso e sempre vale.
- **Rascunho e tema**: rascunhos não aparecem no PWA. Episódio pode ficar sem tema (aparece em "Sem tema"). "Próximo" segue a ordem do tema; sem tema, do mais novo para o mais antigo. "Repetir tema" volta ao início ao acabar. A reprodução automática segue a lista de onde o episódio foi aberto (ex.: só não ouvidos).
- **Usuário único**: criado a partir do `.env` no primeiro start; reiniciar não duplica. Trocar a senha por comando (`docker compose exec api ...`), sem tela.
- **Backup**: script manual de backup e de restauração, documentados e testados uma vez. Sem backup automático nesta versão.
- **Testes ponta a ponta**: rodam só localmente; sem pipeline de CI.

## 17. Fica para quem constrói

Escolha do ORM (Prisma ou Drizzle), biblioteca de UI/estilização, detalhes de layout, estrutura de pastas interna, nomes de variáveis de ambiente, formato exato das respostas da API, algoritmo de geração da capa padrão e política de limpeza de arquivos órfãos.

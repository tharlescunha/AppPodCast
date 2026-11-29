# AppPodCast Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Um sistema pessoal de podcasts em Docker: API, painel de upload (computador) e PWA player (celular) com progresso sincronizado e download offline.

**Architecture:** Monorepo npm workspaces. `apps/api` (Fastify + Drizzle + Postgres) guarda dados e serve mídia de um volume. `apps/admin` e `apps/pwa` (React + Vite) são estáticos servidos por nginx. Um `gateway` nginx expõe tudo num único endereço (`/api`, `/admin`, `/`), para um só túnel Cloudflare e cookie de login compartilhado.

**Tech Stack:** TypeScript, Fastify, Drizzle ORM + drizzle-kit, Postgres 16, Zod, argon2, sharp, ffmpeg/ffprobe, React 18, Vite, vite-plugin-pwa (Workbox, modo injectManifest), idb, Vitest, Playwright, Docker Compose, nginx.

**Spec:** `docs/superpowers/specs/2026-11-27-appodcast-design.md`

## Global Constraints

- Interface em português do Brasil; código e identificadores em inglês.
- Tudo atrás de login (inclusive áudio); usuário único criado do `.env` (idempotente); senha com argon2; limite de tentativas no login; cookie httpOnly, SameSite=Lax, validade 90 dias, `Secure` só quando `X-Forwarded-Proto: https`.
- Upload em partes retomável: partes de 20 MiB (20971520 bytes), máximo 2 GiB por arquivo; partes idempotentes.
- Formatos aceitos: mp3, m4a/aac, ogg, wav, flac. mp3/m4a/ogg usados como estão; wav/flac convertidos para m4a (AAC ~128 kbps) por worker, um por vez; original apagado após sucesso, mantido com estado `error` se falhar.
- Estados do episódio: `uploading`, `processing`, `draft`, `published`, `error`. Rascunho/processando/erro nunca aparecem no PWA.
- Estados de escuta: `unheard`, `inprogress`, `heard`. Concluído ao terminar ou ao chegar a ≥ 95% da duração.
- Progresso: servidor limita `clientUpdatedAt` futuro a "agora" e só aceita escrita mais nova que a gravada; `completed` é persistente; "marcar não ouvido" (`reset`) sempre vale.
- Áudio servido só pela API, nomeado por id (`/data/media/audio/<id>.<ext>`), com Range, ETag, `Accept-Ranges: bytes`.
- Capas em webp nos tamanhos 256, 512 e 1024 (sharp); capa padrão (gradiente + iniciais) gerada no cliente.
- Velocidades do player: 0,75 / 1 / 1,25 / 1,5 / 1,75 / 2×. Saltos de ±15 s.
- Docker: `docker compose up -d` sobe tudo; volumes `pgdata` e `media`; `restart: unless-stopped`; healthchecks; migrações automáticas no start da API.
- Sem WAV no cache offline do PWA (só o que o servidor serve: mp3/m4a/ogg).
- Testes ponta a ponta rodam só localmente (sem CI).

## Review Focus

1. Arquivo vazio, ou texto renomeado para `.mp3` → rejeitado com erro claro (HTTP 422), sem linha no banco nem arquivo órfão. (Task 6)
2. Partes enviadas em dobro ou fora de ordem → arquivo final idêntico ao original (checksum). (Task 6)
3. Episódio apagado enquanto está baixado ou tocando → `GET audio` dá 404; o PWA remove o download e pula para o próximo. (Tasks 7, 16)
4. Relógio errado no celular (`clientUpdatedAt` no futuro ou muito antigo) → não sobrescreve progresso mais novo nem fica "preso" no futuro. (Task 9)
5. Título com emoji, 300 caracteres, nome de arquivo com acento/espaço/`../` → gravado com segurança (nome em disco é o id; título truncado em 200 com erro 422 acima disso). (Tasks 5, 6)

---

## Estrutura de arquivos

```
package.json  tsconfig.base.json  .gitignore  .env.example  README.md
docker-compose.yml  docker-compose.dev.yml
gateway/nginx.conf
scripts/backup.sh  scripts/restore.sh
packages/shared/src/{index.ts,schemas.ts,types.ts}
apps/api/src/
  server.ts  app.ts  config.ts
  db/{schema.ts,client.ts,migrate.ts}   apps/api/drizzle/ (migrações)
  auth/{password.ts,session.ts,routes.ts,seed.ts}  cli/set-password.ts
  topics/routes.ts   episodes/{routes.ts,dto.ts,listen-status.ts}
  covers/images.ts   uploads/{routes.ts,store.ts,probe.ts}
  media/audio-route.ts   worker/convert.ts   progress/{routes.ts,rules.ts}
  home/routes.ts   test/helpers.ts
apps/admin/src/{main.tsx,api.ts,pages/*,upload/uploader.ts}
apps/pwa/src/{main.tsx,sw.ts,api.ts,pages/*,player/*,sync/*,offline/*}
e2e/smoke.spec.ts
```

---

### Task 1: Monorepo, pacote shared e Postgres de desenvolvimento

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `docker-compose.yml` (só `postgres` por enquanto), `docker-compose.dev.yml` (publica `127.0.0.1:5433`)
- Create: `packages/shared/{package.json,src/index.ts,src/schemas.ts,src/types.ts}`
- Test: `packages/shared/src/schemas.test.ts`

**Interfaces:**
- Produces (em `@appodcast/shared`):
  - `type EpisodeState = 'uploading'|'processing'|'draft'|'published'|'error'`
  - `type ListenStatus = 'unheard'|'inprogress'|'heard'`
  - `interface ProgressDTO { episodeId: string; positionSeconds: number; completed: boolean; playCount: number; clientUpdatedAt: number; lastPlayedAt: string }`
  - `interface EpisodeDTO { id; title; description; notes; topicId: string|null; order: number; state: EpisodeState; errorMessage: string|null; durationSeconds: number|null; sizeBytes: number; mime: string; audioVersion: string; coverUrl: string|null; createdAt: string; progress: ProgressDTO|null; listenStatus: ListenStatus }`
  - `interface TopicDTO { id; name; description; coverUrl: string|null; episodeCount: number; createdAt: string }`
  - Zod: `loginSchema`, `topicInputSchema` (name 1–100, description ≤ 2000), `episodeUpdateSchema` (title 1–200, description ≤ 5000, notes ≤ 100000, `topicId` uuid|null, `state` 'draft'|'published', todos opcionais), `progressInputSchema { positionSeconds: number ≥ 0; clientUpdatedAt: int }`, `uploadInitSchema { filename: string; size: int 1..2147483648 }`
  - Constantes: `PART_SIZE = 20971520`, `MAX_UPLOAD_BYTES = 2147483648`, `COMPLETE_RATIO = 0.95`

- [ ] **Step 1: Escrever o teste que falha** — `schemas.test.ts`: `episodeUpdateSchema` rejeita título com 201 caracteres e aceita título com emoji de 200; `progressInputSchema` rejeita `positionSeconds: -1`; `uploadInitSchema` rejeita `size: 0` e `size: 2147483649`; `PART_SIZE === 20971520`.
- [ ] **Step 2: Rodar e ver falhar** — `git init` (a pasta ainda não é repositório), `npm install`, `npm run test -w packages/shared`. Esperado: FAIL (módulo inexistente).
- [ ] **Step 3: Implementar** o workspace raiz (scripts `test`, `build`, `lint` repassando aos workspaces), `tsconfig.base.json` (strict, ES2022, NodeNext) e os módulos de `packages/shared` conforme Interfaces. Compose do Postgres 16 com usuário/senha/db `podcast`; `docker-compose.dev.yml` publica a porta 5433. `.env.example` lista `DATABASE_URL`, `TEST_DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `MEDIA_DIR`.
- [ ] **Step 4: Rodar e ver passar** — `npm run test -w packages/shared`. Esperado: PASS.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "chore: monorepo e pacote shared"`

---

### Task 2: API base — config, banco, migrações e health

**Files:**
- Create: `apps/api/{package.json,tsconfig.json,drizzle.config.ts}`, `src/{config.ts,app.ts,server.ts}`, `src/db/{schema.ts,client.ts,migrate.ts}`, `src/test/helpers.ts`
- Test: `apps/api/src/app.test.ts`

**Interfaces:**
- Consumes: `@appodcast/shared`.
- Produces:
  - `loadConfig(env: NodeJS.ProcessEnv): Config` com `{ databaseUrl, mediaDir, sessionSecret, adminUsername, adminPassword, port }`; falha com mensagem clara se faltar variável obrigatória.
  - `buildApp(config: Config): Promise<FastifyInstance>` (registra plugins e rotas; recebido por todos os testes).
  - Tabelas Drizzle em `db/schema.ts`: `users`, `sessions`, `topics`, `episodes`, `uploads`, `progress` (campos conforme seção 8 do spec; `episodes` com `state`, `errorMessage`, `audioPath`, `mime`, `sizeBytes`, `durationSeconds`, `order`, `audioVersion`; `progress` com `positionSeconds`, `completed`, `playCount`, `clientUpdatedAt` (bigint ms), `lastPlayedAt`).
  - `createTestApp(): Promise<{ app: FastifyInstance; login(): Promise<string> /* cookie */; reset(): Promise<void> }>` em `test/helpers.ts`: usa `TEST_DATABASE_URL`, aplica migrações, usa pasta temporária de mídia, `reset()` trunca todas as tabelas.

- [ ] **Step 1: Teste que falha** — `GET /api/health` responde 200 `{ status: 'ok', db: true }`; `loadConfig({})` lança erro que cita `DATABASE_URL`.
- [ ] **Step 2: Rodar e falhar** — `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres` e `npm run test -w apps/api`. Esperado: FAIL.
- [ ] **Step 3: Implementar** conforme Interfaces; gerar a migração inicial com drizzle-kit e aplicá-la em `migrate.ts` (chamado por `server.ts` antes de escutar). Logs estruturados (pino).
- [ ] **Step 4: Rodar e passar** — mesmo comando. Esperado: PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(api): base, banco e health"`

---

### Task 3: Autenticação

**Files:**
- Create: `src/auth/{password.ts,session.ts,routes.ts,seed.ts}`, `src/cli/set-password.ts`
- Modify: `src/app.ts` (registrar auth e o gancho `requireAuth`)
- Test: `src/auth/auth.test.ts`

**Interfaces:**
- Consumes: `buildApp`, tabelas `users`/`sessions`, `loginSchema`.
- Produces:
  - `hashPassword(p: string): Promise<string>`, `verifyPassword(hash: string, p: string): Promise<boolean>` (argon2id).
  - `seedAdmin(db, config): Promise<void>` — cria o usuário se não existir; não duplica nem altera senha em novo start.
  - Decorator `app.requireAuth` (preHandler) usado por todas as rotas, exceto `/api/health` e `/api/auth/login`; resposta 401 `{ error: 'unauthorized' }`.
  - Rotas: `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`. Cookie `session` com as regras das Global Constraints. Sessões guardadas no banco, expiram em 90 dias.
  - `npm run set-password -w apps/api -- <novaSenha>`.

- [ ] **Step 1: Testes que falham** — login correto → 200 e `set-cookie` com `HttpOnly`; senha errada → 401; 6ª tentativa errada em 1 minuto do mesmo IP → 429; `/api/auth/me` sem cookie → 401, com cookie → 200; cookie tem `Secure` só se enviado `x-forwarded-proto: https`; `seedAdmin` chamado duas vezes deixa 1 usuário; depois de `logout` o cookie antigo dá 401.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- auth`. Esperado: FAIL.
- [ ] **Step 3: Implementar** conforme Interfaces (limite de tentativas com `@fastify/rate-limit` apenas na rota de login).
- [ ] **Step 4: Rodar e passar** — mesmo comando. Esperado: PASS.
- [ ] **Step 5: Commit** — `git commit -am "feat(api): autenticação"`

---

### Task 4: Temas e capas

**Files:**
- Create: `src/topics/routes.ts`, `src/covers/images.ts`
- Test: `src/topics/topics.test.ts`

**Interfaces:**
- Consumes: `app.requireAuth`, `topicInputSchema`, `TopicDTO`.
- Produces:
  - `saveCover(kind: 'topic'|'episode', id: string, input: Buffer): Promise<void>` grava `/data/media/covers/<kind>/<id>-{256,512,1024}.webp`; rejeita não-imagem com erro 422; `deleteCovers(kind, id)`.
  - `GET /api/topics` (com `episodeCount`, só episódios `published` contam para o PWA e todos para `?includeDrafts=true`), `POST /api/topics`, `PATCH /api/topics/:id`, `DELETE /api/topics/:id` (episódios do tema ficam com `topicId = null`), `PUT /api/topics/:id/cover` (multipart, 1 imagem ≤ 10 MB), `GET /api/topics/:id/cover?size=256|512|1024` (webp, `Cache-Control: private, max-age=86400`; 404 se sem capa).

- [ ] **Step 1: Testes que falham** — criar tema devolve `TopicDTO` com `coverUrl: null`; nome vazio → 422; enviar PNG gera os 3 arquivos e `coverUrl` preenchido; enviar um `.txt` como capa → 422 e nada gravado; apagar tema mantém os episódios (`topicId` nulo); tema com emoji no nome é gravado e lido igual.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- topics`. Esperado: FAIL.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): temas e capas"`

---

### Task 5: Episódios (CRUD, filtros, reordenar, stats)

**Files:**
- Create: `src/episodes/{routes.ts,dto.ts,listen-status.ts}`
- Test: `src/episodes/episodes.test.ts`

**Interfaces:**
- Consumes: `saveCover`, `episodeUpdateSchema`, `EpisodeDTO`.
- Produces:
  - `toEpisodeDTO(row, progress): EpisodeDTO` e `listenStatus(progress, durationSeconds): ListenStatus` (`heard` se `completed`; `inprogress` se `positionSeconds > 0`; senão `unheard`).
  - `GET /api/episodes?status=unheard|inprogress|heard&topicId=<uuid|none>&q=<texto>&includeDrafts=true` → `{ items: EpisodeDTO[] }`. Sem `includeDrafts`, só `published`. Ordenação: com `topicId`, por `order`; sem tema ou sem filtro, `createdAt` decrescente. `q` busca em título/descrição, sem diferenciar maiúsculas e acentos.
  - `GET /api/episodes/:id`, `PATCH /api/episodes/:id` (só aceita `state` `draft`|`published` e só quando o estado atual é `draft` ou `published`), `DELETE /api/episodes/:id` (apaga linha, áudio e capas), `PUT /api/episodes/:id/cover`, `GET /api/episodes/:id/cover?size=` (cai na capa do tema), `POST /api/topics/:id/reorder` com `{ episodeIds: string[] }`.
  - `GET /api/stats` → `{ episodes: number; totalSeconds: number; totalBytes: number; heardPercent: number }`.

- [ ] **Step 1: Testes que falham** — rascunho não aparece sem `includeDrafts`; `status=unheard` exclui episódio com progresso; título com 201 caracteres → 422; título de 200 com emoji → ok; `q=cafe` acha "Café"; reordenar muda a ordem de `GET ?topicId=`; `DELETE` remove o arquivo de áudio do disco; `PATCH state='published'` em episódio `processing` → 409; `stats.heardPercent` com 1 de 4 ouvidos = 25.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- episodes`. Esperado: FAIL.
- [ ] **Step 3: Implementar** (busca sem acento com `unaccent` do Postgres, habilitada na migração).
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): episódios"`

---

### Task 6: Upload em partes retomável

**Files:**
- Create: `src/uploads/{routes.ts,store.ts,probe.ts}`
- Test: `src/uploads/uploads.test.ts`, fixtures `src/test/fixtures/{tone.mp3,tone.wav}` (tons de ~1 s gerados com ffmpeg no `beforeAll`)

**Interfaces:**
- Consumes: `UploadInitSchema`, `PART_SIZE`, `episodes` e `uploads`.
- Produces:
  - `POST /api/uploads` `{ filename, size }` → `{ uploadId: string, partSize: number, partCount: number }`; extensão fora da lista → 415.
  - `PUT /api/uploads/:id/parts/:n` (corpo `application/octet-stream`, `n` começando em 0; reenviar a mesma parte sobrescreve) → `{ received: n }`; parte com tamanho errado (todas = `PART_SIZE`, última = resto) → 422.
  - `GET /api/uploads/:id` → `{ receivedParts: number[]; partCount: number }`.
  - `POST /api/uploads/:id/complete` `{ title?: string }` → `EpisodeDTO`. Junta as partes em ordem, valida com `probeAudio(path): Promise<{ durationSeconds: number; mime: string }>` (ffprobe; rejeita arquivo vazio, sem trilha de áudio ou ilegível com 422), grava em `audio/<id>.<ext>`, calcula `audioVersion` (sha1 curto do conteúdo). Título padrão = nome do arquivo sem extensão. Estado final: `draft` para mp3/m4a/ogg; `processing` para wav/flac (Task 8 consome).
  - `DELETE /api/uploads/:id` apaga partes. Uploads sem atividade há 24 h são limpos na inicialização e a cada hora.
  - `store.ts`: `partPath(uploadId, n)`, `assemble(uploadId, destPath): Promise<void>` (streaming, sem carregar tudo na memória).

- [ ] **Step 1: Testes que falham** — fluxo completo com partes de tamanho pequeno injetado por configuração de teste (`partSizeOverride`): arquivo final tem o mesmo sha1 do original; enviar a parte 1 antes da 0 e a parte 0 duas vezes → mesmo sha1; `complete` com parte faltando → 409; arquivo de 0 bytes → 422 e nenhuma linha em `episodes` nem arquivo em `audio/`; texto renomeado `.mp3` → 422 e sem órfãos; `size` acima de 2 GiB → 422; nome `../../etc/passwd.mp3` → episódio criado com título seguro e arquivo em `audio/<uuid>.mp3`; wav → estado `processing`; upload retomado (`GET` mostra partes recebidas após "queda") conclui.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- uploads`. Esperado: FAIL.
- [ ] **Step 3: Implementar** conforme Interfaces. Limites do Fastify: `bodyLimit` de 21 MiB nessas rotas; stream direto para disco.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): upload em partes retomável"`

---

### Task 7: Streaming de áudio com Range

**Files:**
- Create: `src/media/audio-route.ts`
- Test: `src/media/audio.test.ts`

**Interfaces:**
- Consumes: `app.requireAuth`, `episodes`.
- Produces: `GET /api/episodes/:id/audio` — 200 completo ou 206 com `Content-Range`; `Accept-Ranges: bytes`; `ETag: "<audioVersion>"` (responde 304 com `If-None-Match`); `Content-Type` do `mime`; `Cache-Control: private, max-age=0, must-revalidate`; `Range` inválido → 416; episódio inexistente, apagado ou ainda `uploading`/`processing` → 404. Não exige episódio publicado (o painel ouve rascunhos).

- [ ] **Step 1: Testes que falham** — `Range: bytes=0-99` → 206, `Content-Range: bytes 0-99/<total>`, 100 bytes; `bytes=100-` devolve o resto; `bytes=999999999-` → 416; sem cookie → 401; com `If-None-Match` igual → 304; depois de `DELETE` do episódio → 404.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- audio`.
- [ ] **Step 3: Implementar** com `fs.createReadStream({start,end})`.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): streaming com Range"`

---

### Task 8: Worker de conversão (wav/flac → m4a)

**Files:**
- Create: `src/worker/convert.ts`
- Modify: `src/server.ts` (inicia o worker), `src/episodes/routes.ts` (rota de retentar)
- Test: `src/worker/convert.test.ts`

**Interfaces:**
- Consumes: `episodes` com `state = 'processing'`, `probeAudio`.
- Produces:
  - `startConvertWorker(db, config, opts?: { intervalMs?: number }): { stop(): Promise<void>; runOnce(): Promise<number> }` — pega um episódio `processing` por vez, converte com `ffmpeg -c:a aac -b:a 128k`, atualiza `audioPath`, `mime = 'audio/mp4'`, `sizeBytes`, `durationSeconds`, `audioVersion`, estado `draft`, e apaga o original. Falha → `state = 'error'`, `errorMessage` preenchida, original mantido. Ao iniciar, episódios `processing` de uma execução anterior voltam à fila.
  - `POST /api/episodes/:id/retry` — só para `error`; volta a `processing`.

- [ ] **Step 1: Testes que falham** — com `tone.wav`: `runOnce()` converte, estado `draft`, `.wav` apagado, `mime` `audio/mp4`; wav corrompido → estado `error` com `errorMessage` e arquivo original ainda existente; `retry` em episódio `published` → 409; processa um por vez (dois episódios, um `runOnce` converte um).
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- convert`.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): worker de conversão"`

---

### Task 9: Progresso e tela inicial

**Files:**
- Create: `src/progress/{rules.ts,routes.ts}`, `src/home/routes.ts`
- Test: `src/progress/progress.test.ts`

**Interfaces:**
- Consumes: `progressInputSchema`, `ProgressDTO`, `COMPLETE_RATIO`.
- Produces:
  - `applyProgress(stored: ProgressRow|null, input: { positionSeconds; clientUpdatedAt }, durationSeconds: number|null, nowMs: number): ProgressRow` (pura): limita `clientUpdatedAt` a `nowMs`; se `input.clientUpdatedAt <= stored.clientUpdatedAt` devolve `stored` inalterado; `positionSeconds` limitado à duração; se `position >= 0.95 × duration` marca `completed` e incrementa `playCount` (só na transição); `completed` nunca volta a `false` por `PUT`.
  - `PUT /api/progress/:episodeId` → `ProgressDTO`; `POST /api/progress/:episodeId/reset` (zera posição, `completed=false`, `clientUpdatedAt = now`, sempre vale); `POST /api/progress/:episodeId/complete`; `GET /api/progress` → `ProgressDTO[]`.
  - `GET /api/home` → `{ continueListening: EpisodeDTO[] /* inprogress, por lastPlayedAt desc, máx 10 */, newest: EpisodeDTO[] /* unheard publicados, máx 10 */, topics: TopicDTO[] }`.

- [ ] **Step 1: Testes que falham** (unitários de `applyProgress` + API) — escrita mais antiga que a gravada é ignorada; `clientUpdatedAt` 10 dias no futuro vira "agora" e uma escrita seguinte com horário real posterior ao "agora" ainda é aceita; posição em 96% da duração → `completed=true`, `playCount=1`; nova escrita com posição 10 s → continua `completed=true`, `playCount=1`; `reset` depois de concluído → `unheard` e vale mesmo com `clientUpdatedAt` antigo enviado depois; `home.continueListening` não inclui rascunhos nem ouvidos.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/api -- progress`.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(api): progresso e home"`

---

### Task 10: Gateway, Dockerfiles e Compose completo

**Files:**
- Create: `gateway/nginx.conf`, `apps/api/Dockerfile` (com ffmpeg), `apps/admin/Dockerfile`, `apps/pwa/Dockerfile` (build Vite → nginx estático), `.dockerignore`
- Modify: `docker-compose.yml` (serviços `gateway`, `api`, `admin`, `pwa`, `postgres`, `cloudflared` em `profiles: ["tunnel"]`), `.env.example`
- Test: `scripts/smoke-compose.sh`

**Interfaces:**
- Produces: gateway em `:8080` do host (`GATEWAY_PORT`); `/api/` → `api:3000` com `client_max_body_size 25m`, `proxy_request_buffering off`, `proxy_read_timeout 600s`, repassa `X-Forwarded-Proto` e `X-Forwarded-For`, não bufferiza resposta de áudio; `/admin/` → `admin:80` (base `/admin/`); `/` → `pwa:80`; `/sw.js` e `index.html` do PWA com `Cache-Control: no-cache`. Healthchecks: `api` em `/api/health`, `postgres` com `pg_isready`, `gateway` depende de `api` saudável. Volumes `pgdata`, `media`.

- [ ] **Step 1: Escrever o teste de fumaça** — `scripts/smoke-compose.sh`: sobe o compose, espera saudável, e verifica: `curl /api/health` = 200; `curl /` e `curl /admin/` = 200 com HTML; `curl -H 'X-Forwarded-Proto: https' -i /api/auth/login` (senha errada) = 401.
- [ ] **Step 2: Rodar e falhar** — `bash scripts/smoke-compose.sh`. Esperado: FAIL (serviços inexistentes).
- [ ] **Step 3: Implementar** conforme Interfaces (admin e pwa podem ser placeholders de uma página até as Tasks 11 e 13; o Dockerfile já faz o build do Vite).
- [ ] **Step 4: Rodar e passar** — `bash scripts/smoke-compose.sh`. Esperado: todas as linhas `OK`.
- [ ] **Step 5: Commit** — `git commit -am "feat: gateway e compose"`

---

### Task 11: Painel — base, login, temas, episódios, estatísticas

**Files:**
- Create: `apps/admin/{package.json,vite.config.ts,index.html}`, `src/{main.tsx,api.ts}`, `src/pages/{Login,Dashboard,Episodes,EpisodeEdit,Topics}.tsx`
- Test: `apps/admin/src/api.test.ts`

**Interfaces:**
- Consumes: DTOs de `@appodcast/shared`, rotas das Tasks 3–5, 8.
- Produces: `api` tipado: `login`, `logout`, `me`, `listEpisodes(params)`, `updateEpisode`, `deleteEpisode`, `retryEpisode`, `listTopics`, `createTopic`, `updateTopic`, `deleteTopic`, `reorderTopic`, `uploadCover`, `getStats`. Em qualquer 401 redireciona para o login. Páginas conforme seção 10 do spec (lista com busca/filtros e status colorido por estado, edição com título/descrição/notas/tema/capa/publicar, exclusão com confirmação). Capa padrão: `defaultCover(name: string): { background: string; initials: string }` em `apps/admin/src/cover.ts` (mesma função copiada em `apps/pwa/src/cover.ts`; sem pacote extra, YAGNI).

- [ ] **Step 1: Testes que falham** — `api.test.ts` com `fetch` falso: resposta 401 dispara o redirecionamento ao login; `listEpisodes({status:'unheard', q:'café'})` monta a query correta e com escape; `defaultCover('Física Quântica').initials === 'FQ'` e a mesma entrada dá o mesmo gradiente.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/admin`.
- [ ] **Step 3: Implementar** (React Router com basename `/admin`; estilo próprio simples, tema escuro; textos em português).
- [ ] **Step 4: Rodar e passar**, e conferir manualmente no navegador (`npm run dev -w apps/admin` com proxy de `/api` para a API local): entrar, criar tema, editar episódio.
- [ ] **Step 5: Commit** — `git commit -am "feat(admin): base, temas, episódios"`

---

### Task 12: Painel — upload em lote retomável

**Files:**
- Create: `apps/admin/src/upload/uploader.ts`, `src/pages/Upload.tsx`
- Test: `apps/admin/src/upload/uploader.test.ts`

**Interfaces:**
- Consumes: rotas de upload (Task 6).
- Produces: `uploadFile(file: File, deps: { fetch: typeof fetch }, hooks: { onProgress(sent: number, total: number): void; signal?: AbortSignal }): Promise<EpisodeDTO>` — inicia, consulta partes já recebidas, envia as faltantes (3 tentativas por parte com espera crescente, 2 partes em paralelo), conclui. `class UploadQueue { add(files: File[]): void; onChange(cb): void; retry(id): void }` — processa 1 arquivo por vez; falha de um não para os demais; título inicial = nome sem extensão. Tela: arrastar vários arquivos, barra por arquivo, erro com botão "Tentar de novo", ao terminar link para editar.

- [ ] **Step 1: Testes que falham** — arquivo de 3 partes e 'fetch' falso que falha 2× a parte 1 → termina após reenvios; `GET` informa partes {0} já recebidas → só envia 1 e 2; falha definitiva em um arquivo da fila → o próximo ainda é enviado; `onProgress` chega ao total no fim; arquivo de 0 bytes é recusado antes de qualquer requisição, com mensagem em português.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/admin -- uploader`.
- [ ] **Step 3: Implementar** conforme Interfaces (`file.slice(start, end)` para cada parte).
- [ ] **Step 4: Rodar e passar**, e subir manualmente um arquivo de > 100 MB pelo painel contra a API local.
- [ ] **Step 5: Commit** — `git commit -am "feat(admin): upload em lote"`

---

### Task 13: PWA — base, login, telas de navegação, manifest

**Files:**
- Create: `apps/pwa/{package.json,vite.config.ts,index.html,public/icons/*}`, `src/{main.tsx,api.ts,cover.ts}`, `src/pages/{Login,Home,Library,Topic,Episode,Settings}.tsx`, `src/sw.ts` (casca mínima; completada na Task 16)
- Test: `apps/pwa/src/api.test.ts`

**Interfaces:**
- Consumes: `GET /api/home`, `GET /api/episodes`, `GET /api/topics`, auth.
- Produces: `api` do PWA (`login`, `me`, `home`, `listEpisodes({status,topicId,q})`, `listTopics`, `getEpisode`, `markHeard(id)` → `POST complete`, `markUnheard(id)` → `POST reset`); telas escuras estilo Spotify, botões grandes, navegação inferior (Início, Biblioteca, Downloads, Ajustes); Biblioteca com filtros Todos / Não ouvidos / Em andamento / Ouvidos e busca; manifest (`name: "AppPodCast"`, `display: standalone`, ícones 192/512 e maskable, cores do tema).

- [ ] **Step 1: Testes que falham** — `api.test.ts` com `fetch` falso: 401 leva ao login; `listEpisodes` nunca envia `includeDrafts`; `markUnheard` chama `POST /api/progress/<id>/reset`.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/pwa`.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar**, e conferir no navegador em largura de celular: lista, filtros, busca.
- [ ] **Step 5: Commit** — `git commit -am "feat(pwa): base e telas"`

---

### Task 14: PWA — sincronização de progresso (offline-first)

**Files:**
- Create: `apps/pwa/src/sync/{progress-store.ts,progress-sync.ts}`
- Test: `apps/pwa/src/sync/progress-sync.test.ts`

**Interfaces:**
- Consumes: `PUT /api/progress/:id`, `GET /api/progress`, `ProgressDTO`.
- Produces:
  - `ProgressStore` (IndexedDB via `idb`): `get(episodeId)`, `put(p: ProgressDTO)`, `queue(p)`, `drainQueue(send: (p: ProgressDTO) => Promise<void>): Promise<void>` (mantém o que falhar).
  - `class ProgressSync { constructor(store, api, now: () => number); record(episodeId: string, positionSeconds: number): void /* grava local a cada chamada; envia ao servidor no máx. a cada 10 s */; flush(): Promise<void> /* chamado em pausa, fim, visibilitychange=hidden e pagehide */; pull(): Promise<void> /* mescla GET /api/progress: vale o de maior clientUpdatedAt; completed local ou remoto → true */; resume(episodeId): Promise<number> }`.
  - `online` event dispara `drainQueue` e `pull`.

- [ ] **Step 1: Testes que falham** (relógio falso) — 30 chamadas de `record` em 10 s geram 1 envio; `flush` envia imediatamente; offline: envios entram na fila e saem em ordem ao voltar; `pull` com servidor mais novo → local atualizado; local mais novo → local mantido e reenviado; `resume` retorna a posição mais recente entre local e servidor; local `completed` + servidor posição baixa → continua `completed`.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/pwa -- progress-sync`.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar.**
- [ ] **Step 5: Commit** — `git commit -am "feat(pwa): sincronização de progresso"`

---

### Task 15: PWA — player, fila e Media Session

**Files:**
- Create: `apps/pwa/src/player/{queue.ts,player.ts,media-session.ts,sleep-timer.ts}`, `src/pages/PlayerScreen.tsx`, `src/components/MiniPlayer.tsx`
- Test: `apps/pwa/src/player/queue.test.ts`, `sleep-timer.test.ts`

**Interfaces:**
- Consumes: `ProgressSync`, `EpisodeDTO`.
- Produces:
  - `type RepeatMode = 'off'|'episode'|'topic'`
  - `class PlayQueue { constructor(items: EpisodeDTO[], startId: string, repeat: RepeatMode); current(): EpisodeDTO; next(): EpisodeDTO|null; prev(): EpisodeDTO|null; setRepeat(m: RepeatMode): void; remove(episodeId: string): void }` — a lista é a de onde o episódio foi aberto (tema por `order`; sem tema, mais novo primeiro; filtro ativo respeitado). `repeat='topic'` volta ao início no fim; `repeat='episode'` repete o atual; `next()` no fim com `off` → `null`.
  - `class Player` (envolve um único `HTMLAudioElement`): `play(queue)`, `toggle()`, `seekBy(±15)`, `seekTo(s)`, `setRate(r)`, `next()`, `prev()`; retoma de `ProgressSync.resume`; chama `record` a cada `timeupdate`, `flush` em pausa/fim/`pagehide`; avanço automático ao `ended`; erro 404 do áudio → `queue.remove` e pula para o próximo (episódio apagado).
  - `setupMediaSession(player)`: título, tema, capa (512), ações `play`, `pause`, `previoustrack`, `nexttrack`, `seekbackward`, `seekforward`, `seekto`, e `setPositionState`.
  - `createSleepTimer(setTimeoutFn, onFire): { start(minutes: number): void; cancel(): void; remainingMs(): number }` com opções 15/30/45/60 min e "fim do episódio".

- [ ] **Step 1: Testes que falham** — `PlayQueue`: `next()` segue `order`; `repeat='topic'` no último volta ao primeiro; `repeat='episode'` repete; `repeat='off'` no último → `null`; `remove` do atual passa para o seguinte; `prev()` no primeiro devolve o primeiro. `sleepTimer` com relógio falso dispara após 30 min e `cancel` impede.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/pwa -- player`.
- [ ] **Step 3: Implementar** conforme Interfaces. Tela do player: capa grande, barra de tempo arrastável, ±15, anterior/próximo, velocidade, repetir, timer; mini-player persistente nas outras telas.
- [ ] **Step 4: Rodar e passar**, e conferir no navegador: tocar, arrastar a barra, trocar de episódio, recarregar a página e retomar a posição.
- [ ] **Step 5: Commit** — `git commit -am "feat(pwa): player e fila"`

---

### Task 16: PWA — offline (service worker e downloads)

**Files:**
- Create: `apps/pwa/src/offline/{range.ts,downloads.ts}`, `src/pages/Downloads.tsx`
- Modify: `apps/pwa/src/sw.ts`, `vite.config.ts` (injectManifest)
- Test: `apps/pwa/src/offline/range.test.ts`, `downloads.test.ts`

**Interfaces:**
- Consumes: `GET /api/episodes/:id/audio`, `audioVersion`.
- Produces:
  - `sliceRange(body: ArrayBuffer, rangeHeader: string|null, contentType: string): Response` — 200 sem `Range`; 206 com `Content-Range`/`Content-Length` corretos; `bytes=N-` e `bytes=N-M` suportados; fora do intervalo → 416.
  - `class Downloads { constructor(cacheName = 'audio-v1', fetchFn, store); download(ep: EpisodeDTO, onProgress): Promise<void>; remove(episodeId): Promise<void>; has(ep: EpisodeDTO): Promise<boolean> /* confere versão */; usage(): Promise<{ count: number; bytes: number }>; reconcile(episodes: EpisodeDTO[]): Promise<{ stale: string[]; missing: string[] }> }` — chave de cache `/api/episodes/<id>/audio?v=<audioVersion>`; versão nova invalida a antiga; episódio que não existe mais no servidor (404 na reconciliação) tem o download removido.
  - SW: precaching da casca (Workbox); rota `/api/episodes/:id/audio` responde do cache de downloads com `sliceRange` quando existir, senão vai à rede; navegação offline cai no `index.html`; demais chamadas `/api/` são rede-primeiro (sem cache de dados de auth).
  - Tela Downloads: lista, espaço usado, apagar, "baixar tema inteiro", aviso "baixar de novo" para itens expulsos pelo iOS (pergunta antes de rebaixar).

- [ ] **Step 1: Testes que falham** — `sliceRange` com `bytes=0-99` de 1000 bytes → 206 e 100 bytes; `bytes=900-` → 100 bytes; `bytes=2000-` → 416; sem `Range` → 200 com tudo. `Downloads`: baixar e `has` → true; `audioVersion` diferente → `has` false e `reconcile.stale` contém o id; 404 na reconciliação remove o item (Review Focus 3); `usage` soma os bytes.
- [ ] **Step 2: Rodar e falhar** — `npm run test -w apps/pwa -- offline`.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar**, e conferir no Chrome (DevTools → Offline): baixar um episódio, ficar offline, tocar e arrastar a barra.
- [ ] **Step 5: Commit** — `git commit -am "feat(pwa): offline e downloads"`

---

### Task 17: Backup, restauração, README e ponta a ponta

**Files:**
- Create: `scripts/backup.sh`, `scripts/restore.sh`, `README.md`, `e2e/smoke.spec.ts`, `playwright.config.ts`, `docs/checklist-aparelho-real.md`
- Test: `e2e/smoke.spec.ts`, `scripts/test-backup.sh`

**Interfaces:**
- Produces:
  - `scripts/backup.sh <destino>` → cria `<destino>/appodcast-AAAAMMDD-HHMM/{db.sql.gz,media.tar.gz}` (pg_dump pelo container `postgres` + tar do volume `media`).
  - `scripts/restore.sh <pasta-do-backup>` → restaura banco e mídia com confirmação interativa.
  - `README.md` (português): subir (`docker compose up -d`), apontar o túnel para `gateway:80` (ou `http://localhost:8080`), criar a senha (`.env`), trocar senha, instalar o PWA no iPhone/Android, backup/restauração.
  - `docs/checklist-aparelho-real.md`: tocar com tela bloqueada, controles do carro/Bluetooth, arrastar barra no Safari, offline no iOS, upload de arquivo grande pelo túnel.

- [ ] **Step 1: Escrever os testes que falham** — `test-backup.sh`: sobe o compose, cria um episódio, roda `backup.sh`, apaga os volumes, roda `restore.sh`, confere que o episódio e o áudio existem de novo. `smoke.spec.ts` (Playwright, contra o compose): entra no painel, sobe `tone.mp3`, publica, abre o PWA, toca, verifica `audio.currentTime > 0`, recarrega e confere que a posição foi retomada.
- [ ] **Step 2: Rodar e falhar** — `bash scripts/test-backup.sh` e `npx playwright test`. Esperado: FAIL.
- [ ] **Step 3: Implementar** conforme Interfaces.
- [ ] **Step 4: Rodar e passar** — ambos. Depois executar o checklist em aparelho real e anotar os resultados no próprio arquivo.
- [ ] **Step 5: Commit** — `git commit -am "feat: backup, README e e2e"`

---

## Auto-revisão

- **Cobertura do spec:** seções 2/10/11 (painel e PWA) → Tasks 11–16; 7 (arquitetura) → 10; 8 (dados) → 2; 9 (API) → 3–9; 12 (segurança) → 3; 13 (operação) → 10 e 17; 14 (testes) → cada task + 17; 15 (riscos: iOS, Range em SW, túnel, conversão) → 7, 12, 16, 17; decisões da seção 16 (rede local, WAV, offline, conflito, rascunho/tema, usuário único, backup, e2e local) → Global Constraints e Tasks 3, 6, 8, 9, 15, 16, 17.
- **Consistência de tipos:** `EpisodeDTO`, `ProgressDTO`, `PART_SIZE`, `COMPLETE_RATIO` vêm só de `@appodcast/shared`; `probeAudio` (Task 6) é reutilizado na Task 8; `ProgressSync.resume` (Task 14) é consumido na Task 15; `audioVersion` (Task 6/8) é a chave de cache da Task 16.
- **Lacunas conhecidas:** nenhuma. Pontos só validáveis em aparelho real (Safari/Range, controles do carro, evicção do iOS) estão no checklist da Task 17.

---

### Task 18: Painel — escolher o tema no envio e mover episódios em lote

> Adicionada em 2026-11-28 a pedido do dono ("grupos de podcast": política, agronomia… cada um com vários episódios). Os temas já existem (Tasks 4, 11, 13); falta o fluxo de subir uma leva já dentro do tema certo.

**Files:**
- Modify: `apps/admin/src/upload/queue.ts`, `apps/admin/src/pages/Upload.tsx`, `apps/admin/src/pages/Episodes.tsx`, `apps/admin/src/api.ts` (só se faltar algo)
- Create: `apps/admin/src/components/TopicSelect.tsx`, `apps/admin/src/bulk.ts`
- Test: `apps/admin/src/upload/queue.test.ts` (estender), `apps/admin/src/bulk.test.ts`

**Interfaces:**
- Consumes: `UploadQueue` (Task 12), `api.listTopics/createTopic/updateEpisode` (Task 11), `PATCH /api/episodes/:id { topicId }` (Task 5).
- Produces: `UploadQueue.add(files: File[], opts?: { topicId?: string | null }): void` — cada item guarda o `topicId` escolhido NO MOMENTO de adicionar; `QueueItem` ganha `topicId?: string | null` e `topicWarning?: string`; `applyTopic(id)` reaplica o tema de um item concluído cujo PATCH falhou. `bulkMoveToTopic(ids: string[], topicId: string | null, deps: { updateEpisode }): Promise<{ ok: string[]; failed: { id: string; message: string }[] }>` em `src/bulk.ts`.

- [ ] **Step 1: Testes que falham** — na fila: arquivo adicionado com `topicId: 'T1'` → depois do `complete` é chamado `PATCH /api/episodes/<id>` com `{ topicId: 'T1' }` (uma vez); dois lotes com temas diferentes mantêm cada um o seu; sem tema → nenhum PATCH; PATCH falha (500/rede) → item `done` com `topicWarning` em pt-BR e o episódio continua na lista; `applyTopic` reaplica com sucesso e limpa o aviso; wav/flac (episódio `processing`) também recebe o PATCH de `topicId` (a API permite editar tema em qualquer estado — verificar na rota; se não permitir, aplicar quando sair de `processing` e documentar); falha de um PATCH não impede o próximo arquivo. Em `bulk`: move N ids, coleta falhas sem abortar o resto, executa em sequência, `topicId: null` remove do tema.
- [ ] **Step 2: Rodar e ver falhar** — `npm run test -w apps/admin`.
- [ ] **Step 3: Implementar** — `TopicSelect` (select acessível com "Sem tema", os temas existentes e "+ Novo tema…" que abre um campo inline para o nome e cria o tema via `createTopic`, já selecionando-o; erros de validação/duplicidade em pt-BR); na página Enviar, o seletor fica acima da área de soltar arquivos, lembra a última escolha em `localStorage` (try/catch) e mostra o tema em cada item da fila; a página Episódios ganha seleção por checkbox (com "selecionar todos" do filtro atual) e uma barra "Mover para tema…" que usa `bulkMoveToTopic` e mostra o resumo ("5 movidos, 1 falhou"). Visual no padrão do painel (Task 11).
- [ ] **Step 4: Rodar e ver passar** — `npm run test -w apps/admin` e `npm run build -w apps/admin`. Se a API local (Postgres de teste em 127.0.0.1:55433) estiver acessível, conferir no navegador: criar o tema "Política" no seletor, enviar 3 arquivos pequenos, ver os 3 no tema; mover 2 para "Agronomia" pela lista; senão, dizer que não foi possível.
- [ ] **Step 5: Commit** — `git commit -m "feat(admin): tema no envio e mover em lote"`

---

## Fase 2 — melhorias pedidas pelo dono (2026-11-28)

> O dono liberou continuar o desenvolvimento ("do jeito que imaginar"): fechar as lacunas conhecidas e adicionar as ideias propostas. As regras da Fase 1 continuam valendo (Global Constraints, pt-BR, LF, sem NUL cru, TDD, revisão por tarefa). Docker e o Postgres de teste (127.0.0.1:55433) estão funcionando. O app de teste do dono roda no projeto compose `appodcast-local` (porta 8080) — NÃO derrubar nem recriar esse projeto; use projetos de teste próprios (`appodcast-*`) nas verificações com Docker.

### Task 19: Organização — "Sem tema", ordem dos temas e reabrir no último episódio

**Files:** `apps/api/src/topics/routes.ts` (+ teste), `apps/admin/src/pages/Topics.tsx`, `apps/admin/src/api.ts`, `apps/pwa/src/pages/{Home,Library,Topic}.tsx`, `apps/pwa/src/api.ts`, `apps/pwa/src/player/` (restauração), testes correspondentes.

**Interfaces:**
- API: `POST /api/topics/reorder { topicIds: string[] }` (transação; lista parcial renumera o resto depois, como no reorder de episódios; ids inexistentes → 422); `GET /api/topics` passa a vir ordenado por `order` e depois nome (a coluna `order` já existe em `topics`; nova migração só se faltar índice/default). Novos temas entram no fim.
- Admin: botões subir/descer na página Temas (acessíveis, com foco e aria-labels) que chamam o reorder.
- PWA: card/entrada "Sem tema" (rota `/tema/sem-tema`, lista `topicId=none`, "Reproduzir tudo", baixar tudo) aparece na grade de temas do Início e como opção no filtro da Biblioteca somente se existir episódio sem tema; a ordem dos temas segue a do servidor.
- PWA: reabrir o app já mostra o último episódio no mini-player, PAUSADO, na posição salva (nunca toca sozinho): guardar `{episodeId, listIds}` em localStorage (try/catch) a cada troca de episódio; no início da sessão (após sync/pull) carregar via `Player.loadPaused(queue)`; se o episódio foi removido/despublicado, limpar sem erro.

- [ ] Step 1: testes que falham (reorder parcial/completo/id estranho/transação; ordem do GET; entrada "Sem tema" só quando há órfãos; restauração: lembra, carrega pausado na posição, ignora episódio removido, não dispara play).
- [ ] Step 2: rodar e ver falhar.
- [ ] Step 3: implementar.
- [ ] Step 4: rodar suites (api com banco, admin, pwa) e builds.
- [ ] Step 5: commits pequenos (`feat(api): ordenar temas`, `feat(pwa): sem tema e ultimo episodio`).

### Task 20: Texto — Markdown seguro, roteiro no player e busca no roteiro

**Files:** `apps/pwa/src/components/Markdown.tsx` (+ util), `apps/pwa/src/pages/{Episode,PlayerScreen}.tsx`, `apps/admin/src/pages/EpisodeEdit.tsx` (prévia), `apps/api/src/episodes/{queries.ts,routes.ts}` (busca), testes.

**Interfaces:**
- `renderMarkdown(src: string)` devolve elementos React (ou HTML sanitizado): suporta títulos, negrito/itálico, listas, links (somente http/https/mailto, `rel="noopener noreferrer"`, `target=_blank`), código, citação, parágrafos; NUNCA `dangerouslySetInnerHTML` sem sanitização; HTML cru do texto é escapado/removido; imagens desligadas. Preferir uma biblioteca pequena e consolidada (por exemplo `marked` + `DOMPurify`, ou `react-markdown` sem plugins de HTML) ou um renderizador próprio de subconjunto testado contra payloads XSS. Descrição e roteiro usam o mesmo componente.
- PWA: botão "Texto" no player completo abre uma folha com o roteiro (Markdown) do episódio atual (rolável, tamanho da fonte A−/A+ guardado em localStorage; funciona offline porque o DTO vem do índice de downloads quando baixado).
- Admin: prévia (alternar Editar/Prévia) para descrição e roteiro.
- API: `q` passa a buscar também em `notes`; a Biblioteca do PWA mostra o trecho onde casou quando título/descrição não casam (o servidor devolve `matchSnippet?: string` no DTO de listagem quando `q` está presente; escapar na UI).

- [ ] Step 1: testes (payloads XSS clássicos neutralizados: `<script>`, `javascript:` em link, `onerror`, `<img>`, HTML dentro de código; links externos com rel; listas aninhadas; snippet com acentos; busca em notes sem acento).
- [ ] Steps 2-5 como acima; commits `feat(pwa): markdown seguro e roteiro no player`, `feat(api): busca no roteiro`.

### Task 21: Downloads automáticos por tema

**Files:** `apps/pwa/src/offline/autoDownload.ts` (+ teste), `apps/pwa/src/pages/{Topic,Settings,Downloads}.tsx`, `apps/pwa/src/offline/downloadsStore.ts`.

**Interfaces:** preferência por tema `autoDownload: boolean` (IndexedDB/localStorage com try/catch) com interruptor "Manter os novos episódios baixados" na página do tema; uma rotina `runAutoDownload(deps)` roda ao abrir o app, ao voltar online e ao ficar visível (throttle de 10 min): para cada tema marcado, baixa os episódios publicados ainda não baixados, usando a fila existente (um por vez), respeitando: (a) NÃO baixa se a conexão for celular — usa `navigator.connection` (`type === 'cellular'` ou `saveData`) quando existir; onde a API não existe (iOS Safari) pergunta UMA vez por sessão ("Baixar agora usando seus dados?") e guarda a resposta só para a sessão; (b) limite de espaço configurável em Ajustes ("Parar de baixar acima de X GB", padrão 2 GB, usa `usage()`/`estimate()`); (c) nunca remove nada automaticamente além do que o reconcile já remove; (d) mostra na página Downloads o motivo quando pula ("sem Wi-Fi", "limite atingido").

- [ ] Step 1: testes puros de `runAutoDownload` (seleção dos episódios, throttle, rede celular/saveData, sem API de conexão → pergunta uma vez, limite de espaço, falha de um não bloqueia os outros, idempotência).
- [ ] Steps 2-5; commit `feat(pwa): downloads automaticos por tema`.

### Task 22: Feed RSS privado (ouvir em outros apps de podcast)

**Files:** `apps/api/src/feed/{routes.ts,token.ts,xml.ts}` (+ testes), migração (tabela de configuração do feed), `gateway/nginx.conf` (rota `/feed/`), `apps/admin/src/pages/Settings.tsx` (nova) + rota/menu, README.

**Interfaces / segurança** (esta tarefa expõe conteúdo SEM cookie, então o desenho é conservador):
- O feed é DESLIGADO por padrão. No painel (Ajustes): ligar/desligar, mostrar a URL do feed geral e a de cada tema (botão copiar) e "Gerar novo endereço" (revoga o anterior imediatamente).
- Token: 32 bytes aleatórios (base64url), guardado no banco; comparação em tempo constante; limite de tentativas por IP; resposta 404 uniforme (sem diferenciar token errado de feed desligado); o token NUNCA aparece em logs (redigir a URL nos logs do Fastify e do nginx para `/feed/***`).
- Rotas (sem cookie): `GET /feed/:token/feed.xml` (todos os publicados), `GET /feed/:token/tema/:topicId.xml`, `GET /feed/:token/audio/:episodeId` (Range/ETag/If-Range, reaproveitando o streamer existente), `GET /feed/:token/capa/:kind/:id` (webp 512). Só episódios `published`. Somente leitura. `Cache-Control: private, no-store` no XML; `X-Robots-Tag: noindex`.
- RSS 2.0 + namespace iTunes: `<itunes:author>`, `<itunes:image>` (capa do tema/episódio, herdando), `<enclosure url length type>` (mime real do arquivo), `<guid isPermaLink="false">` estável (id do episódio), `<pubDate>` (createdAt), `<itunes:duration>`, descrição em texto simples (Markdown convertido), `<itunes:episode>` pela ordem dentro do tema. XML sempre escapado; títulos com emoji, `&` e `<` testados.
- A URL pública vem de `PUBLIC_BASE_URL` (env, ex.: `https://podcast.seudominio.com`); padrão: deduzida do `Host` / `X-Forwarded-Proto`.
- Gateway: `location /feed/` → API com `proxy_buffering off`, sem log da URL do token.

- [ ] Step 1: testes (feed desligado → 404; token errado → 404 idêntico; token certo → XML válido e escapado; só publicados; Range no áudio do feed; regenerar invalida o antigo; rate limit; token ausente dos logs; XML bem formado verificado com parser).
- [ ] Steps 2-5; commits `feat(api): feed rss privado`, `feat(admin): ajustes do feed`, `docs: feed rss`.

### Task 23: Texto para áudio local (opcional, perfil `tts` do compose)

**Files:** `docker-compose.yml` (serviço `tts` sob `profiles: ["tts"]`), `tts/` (Dockerfile + servidor HTTP mínimo em torno do Piper com voz pt-BR), `apps/api/src/tts/{routes.ts,worker.ts,client.ts}` (+ testes), `apps/admin/src/pages/CreateFromText.tsx`, README.

**Interfaces:** o painel ganha "Criar do texto": título, tema, voz, caixa de texto (Markdown simples → texto falado), botão Gerar; `POST /api/tts { title, text, topicId?, voice? }` cria um episódio `processing` e enfileira um job; o worker divide o texto em blocos (≈ 1000 caracteres, por parágrafo/frase), sintetiza cada bloco no serviço `tts` (`POST http://tts:5002/synthesize {text, voice}` → WAV), concatena e entrega ao pipeline existente (WAV → m4a; estados `processing → draft`; erro com "Tentar de novo"); progresso por blocos visível no painel; texto original guardado em `notes` do episódio; limite de tamanho (ex.: 60 000 caracteres) com erro claro. Se o serviço `tts` não estiver no ar, `GET /api/tts/status` devolve `{available:false}` e a página mostra como habilitar (`docker compose --profile tts up -d`); o resto do app não depende dele. A imagem do TTS baixa a voz no build (sem rede em tempo de execução) e roda como não-root; sem GPU.

- [ ] Step 1: testes (divisão em blocos por frases/limite, serviço fora do ar → status e erro claros, job idempotente/retry, limite de tamanho, estados do episódio, concatenação de WAVs com cabeçalhos corretos usando fixtures geradas).
- [ ] Steps 2-5 + verificação real com o perfil `tts` num projeto de teste (`appodcast-tts-test`): gerar um episódio curto e tocá-lo; commits `feat(tts): servico piper`, `feat(api): criar episodio do texto`, `feat(admin): criar do texto`.

---

## Fase 3 — mais melhorias pedidas pelo dono (2026-11-29)

> O dono pediu para implementar as funcionalidades que faltavam, "se não for demorado". Regras das fases anteriores continuam valendo (pt-BR, LF, sem NUL cru, TDD, revisão por tarefa, a posição de reprodução nunca pode ser perdida, nada de dados móveis sem perguntar, token do feed nunca em log). O app de teste do dono roda no projeto `appodcast-local` (porta 8080): NÃO mexer nele; use projetos próprios (`appodcast-t2x`) para verificações com Docker. A suíte da API usa o Postgres de teste compartilhado (127.0.0.1:55433): nunca rode duas ao mesmo tempo. Fora de escopo (explicado ao dono): notificações push (exigem HTTPS, chaves VAPID e iOS instalado) e telas de abertura (splash) do iPhone.

### Task 24: Trocar o áudio de um episódio

**Files:** `apps/api/src/uploads/routes.ts` (complete com `replaceEpisodeId`), `apps/api/src/worker/convert.ts` (restaurar o estado anterior), migração (coluna do estado a restaurar), `apps/admin/src/pages/EpisodeEdit.tsx`, `apps/admin/src/upload/uploader.ts`, testes.

**Interfaces:** `POST /api/uploads/:id/complete { title?, replaceEpisodeId?: uuid, resetProgress?: boolean }`. Com `replaceEpisodeId`: o episódio precisa existir e estar em `draft`, `published` ou `error` (não `uploading`/`processing`; senão 409); mesma validação de áudio do upload normal (415/422 sem criar nada); em UMA transação o episódio recebe o novo `audioPath` (`audio/<id>.<ext>`), `mime`, `sizeBytes`, `durationSeconds`, `audioVersion` novo; título, descrição, notas, tema, ordem e capa NÃO mudam; o arquivo antigo é removido DEPOIS do commit (melhor esforço; se a extensão for igual, a troca é por rename atômico); para wav/flac o episódio vai a `processing` guardando o estado anterior (`restore_state`: `published`|`draft`) que o worker de conversão restaura ao terminar (em vez de sempre `draft`); progresso de escuta é mantido por padrão (o `resume` já reinicia perto do fim), `resetProgress:true` apaga as linhas de progresso do episódio. Aparelhos com download antigo veem "Atualizar" (audioVersion mudou); o feed passa a anunciar o novo arquivo. Admin: botão "Trocar áudio…" na edição do episódio (diálogo explicando o efeito, escolha de arquivo único, barra de progresso, opção "zerar o progresso de escuta"), reaproveitando `uploadFile` com a nova opção.

- [ ] Step 1: testes (troca de mp3→mp3, mp3→wav com restauração do estado `published`, estado inválido 409, áudio inválido 422 sem alterar nada, arquivo antigo removido, audioVersion muda, progresso mantido/zerado, concorrência com a conversão em andamento → 409, DELETE durante a troca).
- [ ] Steps 2-5: implementar, rodar suítes e Docker (projeto próprio), commits `feat(api): trocar audio do episodio`, `feat(admin): trocar audio`.

### Task 25: Tema inteiro como ouvido/não ouvido, velocidade por tema e atualizar manual (PWA)

**Files:** `apps/pwa/src/pages/{Topic,Home,Library}.tsx`, `apps/pwa/src/components/TopBar.tsx`, `apps/pwa/src/player/{player.ts,rates.ts}`, `apps/pwa/src/sync/progress-sync.ts` (só se faltar uma operação em lote), testes.

**Interfaces:** na página do tema e em "Sem tema": menu "Marcar todos como ouvidos" / "Marcar todos como não ouvidos" (diálogo de confirmação com a contagem; usa `progressSync.markCompleted/markUnheard` por episódio, funciona offline com a fila existente, em sequência com progresso "12 de 40", falha de um não impede os outros, resumo ao final). Velocidade por tema: `rates.ts` guarda `{[topicKey]: rate}` (`topicKey` = id do tema ou `none`) em localStorage (try/catch); ao iniciar um episódio o player usa a velocidade do tema se existir, senão a global; mudar a velocidade no player grava para o tema do episódio atual (e a global continua sendo o padrão dos demais); a tela de velocidade diz "só para este tema" com opção "Usar em todos os temas". Atualizar manual: botão de atualizar no TopBar do Início/Biblioteca/Tema que chama o `reload()` do `useLoad` (com estado de carregando e aria-live), já que o "puxar para atualizar" está desligado.

- [ ] Steps 1-5 (testes puros do lote com fila offline, escolha de velocidade, componentes onde o repositório já testa); commits `feat(pwa): marcar tema inteiro`, `feat(pwa): velocidade por tema e atualizar`.

### Task 26: Favoritos / "Ouvir depois"

**Files:** migração (`episodes.favorite boolean default false` + índice), `apps/api/src/episodes/{routes.ts,dto.ts,queries.ts}`, `packages/shared` (tipo/schema), `apps/pwa/src/{pages,components,api.ts}`, `apps/admin` (coluna/filtro opcional), testes.

**Interfaces:** `PATCH /api/episodes/:id { favorite: boolean }` (aceito em qualquer estado), `EpisodeDTO.favorite: boolean`, `GET /api/episodes?favorite=true`; `GET /api/home` ganha `favorites: EpisodeDTO[]` (publicados, máx. 10, mais recentemente favoritados primeiro: guardar `favorited_at`). PWA: coração em linhas de episódio, página do episódio e player (aria-pressed, 44px, otimista com rollback); seção "Ouvir depois" no Início (só se houver) e chip "Favoritos" na Biblioteca; "Reproduzir tudo" em favoritos. Download offline do DTO preserva o campo. Funciona offline? A ação de favoritar precisa da rede: ao falhar mostra erro curto e desfaz (sem fila offline nesta versão).

- [ ] Steps 1-5; commits `feat(api): favoritos`, `feat(pwa): ouvir depois`.

### Task 27: Capa do feed em 1400 px (Apple Podcasts)

**Files:** `apps/api/src/covers/images.ts`, `apps/api/src/feed/{routes.ts,xml.ts}`, testes.

**Interfaces:** o feed anuncia `itunes:image` (e `<image>` do canal) apontando para `/feed/<token>/capa/<kind>/<id>?size=1400` com resposta `image/jpeg` 1400×1400 (recorte quadrado central, qualidade ~85, sem transparência: fundo branco), gerada a partir da imagem original guardada; como o original pode não existir (só guardamos 256/512/1024 webp), gerar a partir da maior variante disponível ampliando com lanczos3, e salvar a variante `-1400.jpg` no primeiro pedido (cache em disco, escrita atômica, removida junto com as outras capas); para itens sem capa usar o ícone do app gerado em 1400×1400 jpg. As rotas de capa com cookie continuam com 256/512/1024 webp. Atenção às regras do token: nada novo em log; 404 uniforme; `Cache-Control` revalidável; limite de tamanho do arquivo.

- [ ] Steps 1-5; commit `feat(api): capa 1400 no feed`.

### Task 28: Estatísticas de escuta

**Files:** migração (`listen_stats`: dia local, tema opcional, segundos), `apps/api/src/stats/*`, `packages/shared`, `apps/pwa/src/stats/*` + integração com o player, `apps/pwa/src/pages/Stats.tsx` (nova, ligada a Ajustes/Início), `apps/admin/src/pages/Dashboard.tsx` (cartões), testes.

**Interfaces:** o player acumula segundos REALMENTE ouvidos (apenas enquanto toca; soma de deltas de `timeupdate` limitada a, no máximo, 1,5 × o tempo de relógio decorrido; ignora seeks e saltos; a velocidade conta como tempo de áudio, não de relógio) por (dia local do aparelho `YYYY-MM-DD`, episódio/tema) e envia em lotes idempotentes: `POST /api/stats/listening { batchId: uuid, entries: [{ day, episodeId, seconds }] }` (JSON obrigatório; o servidor soma por (dia, tema) só uma vez por `batchId`; `seconds` por entrada ≤ 86 400; `day` válido e não mais de 2 dias no futuro; episódio inexistente é ignorado sem erro), com fila offline durável no aparelho (IndexedDB) que reenvia ao voltar a conexão, ao abrir e ao ficar visível; `GET /api/stats/listening?days=30` → `{ days: [{day, seconds}], topics: [{topicId|null, name, seconds}], totalSeconds, streakDays }` (sequência de dias seguidos com escuta ≥ 1 min). PWA: página "Sua escuta" (barras dos últimos 7/30 dias, total da semana, sequência, temas mais ouvidos) acessível pelo Início; admin: cartões "horas ouvidas na semana". Nada de dados pessoais além de segundos por dia/tema; cabe no backup/restore existentes.

- [ ] Step 1: testes (acumulador puro com seeks/pausas/velocidade/relógio, idempotência do lote, dias de fronteira e fuso, streak, validações, fila offline).
- [ ] Steps 2-5; commits `feat(api): estatisticas de escuta`, `feat(pwa): sua escuta`, `feat(admin): horas ouvidas`.

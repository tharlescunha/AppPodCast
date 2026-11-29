import { createHash } from 'node:crypto';
import { access, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedSettingsInputSchema, type FeedSettingsDTO } from '@appodcast/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { FailureLimiter } from '../auth/rate-limit.js';
import { COVER_SIZES, coverFile, ensureFeedCover, FEED_COVER_SIZE, feedCoverFile } from '../covers/images.js';
import type { Db } from '../db/client.js';
import { episodes, feedSettings, topics } from '../db/schema.js';
import { resolveInsideMedia, serveFile } from '../media/serve.js';
import { buildFeedXml, type FeedItem } from './rss.js';
import { generateFeedToken, isFeedPath, tokensEqual } from './token.js';

const uuid = z.string().uuid();
const AUDIO_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]{1,5})?$/i;
const TOPIC_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.xml$/i;

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

type Row = typeof feedSettings.$inferSelect;

async function loadSettings(db: Db): Promise<Row | undefined> {
  const [row] = await db.select().from(feedSettings).where(eq(feedSettings.id, 1));
  return row;
}

const first = (h: string | string[] | undefined): string | undefined => (Array.isArray(h) ? h[0] : h);

// capa padrão (ícone do app em jpeg 1400): ativo commitado, servido atrás do token
const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets');
const DEFAULT_COVER_FILE = 'feed-default-1400.jpg';
const DEFAULT_COVER_VERSION = '1';

const versionOf = (coverPath: string): string => coverPath.slice(coverPath.lastIndexOf('.') + 1);

/**
 * Origem pública para montar URLs: PUBLIC_BASE_URL, ou X-Forwarded-Proto + Host (o gateway
 * sobrescreve ambos). O Host só serve para montar URLs: é validado (nada fora de host[:porta]
 * entra) e depois escapado pelo serializador XML. Como o token é o segredo, forjar o Host não
 * dá acesso a nada.
 */
export function publicBaseUrl(req: FastifyRequest, configured: string | undefined): string {
  if (configured) return configured;
  const proto =
    first(req.headers['x-forwarded-proto'])?.split(',')[0]?.trim().toLowerCase() === 'https' ? 'https' : 'http';
  const host = first(req.headers.host)?.trim();
  const valid =
    host !== undefined &&
    /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host);
  return `${proto}://${valid ? host : 'localhost'}`;
}

/** URL (token + 1400 px) da capa anunciada em itunes:image; `v` invalida o cache quando a capa muda. */
function feedCoverUrl(base: string, token: string, kind: 'topic' | 'episode', id: string, version: string): string {
  return `${base}/feed/${token}/capa/${kind}/${id}?size=${FEED_COVER_SIZE}&v=${encodeURIComponent(version)}`;
}

/** Cabeçalhos de TODA resposta de /feed: nada indexável, nada de Referer, nada em cache. */
function feedHeaders(_req: FastifyRequest, reply: FastifyReply, done: () => void): void {
  setFeedHeaders(reply);
  done();
}

function setFeedHeaders(reply: FastifyReply): void {
  reply
    .header('Cache-Control', 'private, no-store')
    .header('X-Robots-Tag', 'noindex, nofollow')
    .header('Referrer-Policy', 'no-referrer');
}

/**
 * 404 único (também é o 404 padrão do app): feed desligado, sem token, token errado, rota
 * inexistente e método não suportado são indistinguíveis (corpo e cabeçalhos) e nunca repetem a URL.
 */
export function uniformNotFound(reply: FastifyReply): FastifyReply {
  setFeedHeaders(reply);
  return reply.code(404).send({ error: 'not_found' });
}

/**
 * Guarda precoce (antes de qualquer parser de corpo): sob /feed, inclusive formas não canônicas
 * (`//Feed`, `/api/%2e%2e/feed`), só GET/HEAD existem; o resto responde o 404 uniforme (e não 415).
 */
export function registerFeedGuards(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (!isFeedPath(req.url)) return;
    setFeedHeaders(reply);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      uniformNotFound(reply);
      return reply;
    }
  });
}

/** Rotas de estado do painel só aceitam JSON (objeto): fecha POST de formulário/texto de outra origem. */
export async function requireJsonObject(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!/^application\/json\s*(;|$)/.test(ct)) {
    return reply.code(415).send({ error: 'unsupported_media_type', message: 'Envie application/json.' });
  }
  const b = req.body;
  if (typeof b !== 'object' || b === null || Array.isArray(b)) {
    return reply.code(422).send({ error: 'validation_error', message: 'O corpo deve ser um objeto JSON.' });
  }
}

const ALL_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export async function feedRoutes(app: FastifyInstance): Promise<void> {
  const { db, config } = app;
  const limiter = new FailureLimiter(config.feedRateLimitMax, config.feedRateLimitWindowMs);
  const feedOpts = { onRequest: feedHeaders };

  /**
   * Porteiro das rotas públicas. Só falhas consomem o orçamento do IP; quem acerta nunca é
   * limitado por acertar. O token é comparado AQUI (em tempo constante), não no SQL: assim ele
   * nunca viaja em consulta nem aparece em log do banco.
   */
  async function authorized(req: FastifyRequest, reply: FastifyReply, token: string): Promise<boolean> {
    if (limiter.isLimited(req.ip)) {
      reply
        .code(429)
        .header('Retry-After', Math.ceil(config.feedRateLimitWindowMs / 1000))
        .send({ error: 'too_many_attempts' });
      return false;
    }
    const row = await loadSettings(db);
    const match = tokensEqual(token, row?.token);
    if (!row || !row.enabled || !match) {
      limiter.recordFailure(req.ip);
      uniformNotFound(reply);
      return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ rotas públicas

  type FeedEpisodeRow = { episode: typeof episodes.$inferSelect; topic: typeof topics.$inferSelect | null };

  async function toItems(rows: FeedEpisodeRow[], base: string, token: string): Promise<FeedItem[]> {
    const items = await Promise.all(
      rows.map(async ({ episode: e, topic }): Promise<FeedItem | null> => {
        if (!e.audioPath) return null;
        const file = resolveInsideMedia(config.mediaDir, e.audioPath);
        if (!file) return null;
        let size: number;
        try {
          const st = await stat(file);
          if (!st.isFile()) return null;
          size = st.size;
        } catch {
          return null; // sem arquivo não há o que tocar: fica fora do feed
        }
        const ext = extname(e.audioPath).toLowerCase();
        const safeExt = /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
        let imageUrl: string | null = null;
        if (e.coverPath) {
          imageUrl = feedCoverUrl(base, token, 'episode', e.id, versionOf(e.coverPath));
        } else if (topic?.coverPath) {
          imageUrl = feedCoverUrl(base, token, 'episode', e.id, `t${versionOf(topic.coverPath)}`);
        }
        return {
          id: e.id,
          title: e.title,
          description: e.description,
          createdAt: e.createdAt,
          durationSeconds: e.durationSeconds,
          enclosureUrl: `${base}/feed/${token}/audio/${e.id}${safeExt}`,
          enclosureLength: size,
          enclosureType: e.mime || MIME_BY_EXT[safeExt] || 'application/octet-stream',
          imageUrl,
        };
      }),
    );
    return items.filter((i): i is FeedItem => i !== null);
  }

  // sem capa nenhuma: o ícone do app em 1400 (rota protegida pelo token, sem depender do PWA)
  const iconUrl = (base: string, token: string) =>
    `${base}/feed/${token}/capa/default?size=${FEED_COVER_SIZE}&v=${DEFAULT_COVER_VERSION}`;

  // Feed geral: todos os publicados, mais novos primeiro (itunes:type episodic).
  app.get<{ Params: { token: string } }>('/feed/:token/feed.xml', feedOpts, async (req, reply) => {
    const { token } = req.params;
    if (!(await authorized(req, reply, token))) return reply;
    const base = publicBaseUrl(req, config.publicBaseUrl);
    const rows = await db
      .select({ episode: episodes, topic: topics })
      .from(episodes)
      .leftJoin(topics, eq(topics.id, episodes.topicId))
      .where(eq(episodes.state, 'published'))
      .orderBy(desc(episodes.createdAt), asc(episodes.id));
    const xml = buildFeedXml({
      title: 'AppPodCast',
      description: 'Episódios publicados no AppPodCast.',
      link: base,
      selfUrl: `${base}/feed/${token}/feed.xml`,
      imageUrl: iconUrl(base, token),
      type: 'episodic',
      items: await toItems(rows, base, token),
    });
    return reply.type('application/rss+xml; charset=utf-8').send(xml);
  });

  // Feed de um tema: itunes:type serial; itunes:episode = posição na ordem do tema (1 = primeiro);
  // os itens saem do último para o primeiro (convenção RSS: o mais recente no topo; apps que
  // respeitam `serial` reordenam por itunes:episode).
  app.get<{ Params: { token: string; file: string } }>('/feed/:token/tema/:file', feedOpts, async (req, reply) => {
    const { token, file } = req.params;
    if (!(await authorized(req, reply, token))) return reply;
    const m = TOPIC_FILE_RE.exec(file);
    if (!m) return uniformNotFound(reply);
    const topicId = m[1]!.toLowerCase();
    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    if (!topic) return uniformNotFound(reply);
    const base = publicBaseUrl(req, config.publicBaseUrl);
    // mesma ordenação do painel (reordenar episódios do tema)
    const rows = await db
      .select({ episode: episodes, topic: topics })
      .from(episodes)
      .leftJoin(topics, eq(topics.id, episodes.topicId))
      .where(and(eq(episodes.topicId, topicId), eq(episodes.state, 'published')))
      .orderBy(asc(episodes.order), desc(episodes.createdAt), asc(episodes.id));
    // numera só quem entra no feed (arquivo existente), na ordem do tema
    const items = await toItems(rows, base, token);
    const numbered = items.map((it, i) => ({ ...it, episodeNumber: i + 1 })).reverse();
    const xml = buildFeedXml({
      title: topic.name,
      description: topic.description || `Episódios do tema ${topic.name}.`,
      link: base,
      selfUrl: `${base}/feed/${token}/tema/${topic.id}.xml`,
      imageUrl: topic.coverPath
        ? feedCoverUrl(base, token, 'topic', topic.id, versionOf(topic.coverPath))
        : iconUrl(base, token),
      type: 'serial',
      items: numbered,
    });
    return reply.type('application/rss+xml; charset=utf-8').send(xml);
  });

  // Áudio: o mesmo streamer da rota com cookie (Range, ETag, If-Range, 304/416, HEAD).
  // Aceita `<uuid>` ou `<uuid>.<ext>` (algumas apps decidem o tipo pela extensão da URL).
  app.get<{ Params: { token: string; file: string } }>('/feed/:token/audio/:file', feedOpts, async (req, reply) => {
    const { token, file } = req.params;
    if (!(await authorized(req, reply, token))) return reply;
    const m = AUDIO_FILE_RE.exec(file);
    if (!m) return uniformNotFound(reply);
    const [ep] = await db
      .select()
      .from(episodes)
      .where(and(eq(episodes.id, m[1]!.toLowerCase()), eq(episodes.state, 'published')));
    if (!ep || !ep.audioPath) return uniformNotFound(reply);
    return serveFile(req, reply, {
      mediaDir: config.mediaDir,
      relPath: ep.audioPath,
      etag: `"${ep.audioVersion}"`,
      contentType: ep.mime || 'application/octet-stream',
      notFound: () => uniformNotFound(reply),
    });
  });

  /**
   * `?size`: ausente ou 256/512/1024 = webp (ausente = 512, como nos endereços já compartilhados);
   * 1400 = jpeg quadrado para Apple Podcasts. Qualquer outro valor (ou repetido) = 404 uniforme.
   */
  function parseCoverSize(raw: unknown): number | null {
    if (raw === undefined) return 512;
    if (typeof raw !== 'string' || !/^[0-9]{1,4}$/.test(raw)) return null;
    const n = Number(raw);
    return n === FEED_COVER_SIZE || (COVER_SIZES as readonly number[]).includes(n) ? n : null;
  }

  // Capa padrão (ícone do app, jpeg 1400): só com token e só `size=1400`.
  app.get<{ Params: { token: string }; Querystring: { size?: unknown } }>(
    '/feed/:token/capa/default',
    feedOpts,
    async (req, reply) => {
      if (!(await authorized(req, reply, req.params.token))) return reply;
      if (parseCoverSize(req.query.size) !== FEED_COVER_SIZE) return uniformNotFound(reply);
      return serveFile(req, reply, {
        mediaDir: ASSETS_DIR,
        relPath: DEFAULT_COVER_FILE,
        etag: `"default-${DEFAULT_COVER_VERSION}-${FEED_COVER_SIZE}"`,
        contentType: 'image/jpeg',
        notFound: () => uniformNotFound(reply),
      });
    },
  );

  // Capas: tema; episódio (só publicado) com a mesma herança da rota com cookie:
  // a própria, senão a do tema; sem nenhuma, 404 (o app usa a imagem do canal).
  app.get<{ Params: { token: string; kind: string; id: string }; Querystring: { size?: unknown } }>(
    '/feed/:token/capa/:kind/:id',
    feedOpts,
    async (req, reply) => {
      const { token, kind, id: rawId } = req.params;
      if (!(await authorized(req, reply, token))) return reply;
      const id = uuid.safeParse(rawId);
      if (!id.success || (kind !== 'topic' && kind !== 'episode')) return uniformNotFound(reply);
      const size = parseCoverSize(req.query.size);
      if (size === null) return uniformNotFound(reply);

      const candidates: { kind: 'topic' | 'episode'; id: string; coverPath: string }[] = [];
      if (kind === 'topic') {
        const [t] = await db.select().from(topics).where(eq(topics.id, id.data));
        if (t?.coverPath) candidates.push({ kind: 'topic', id: t.id, coverPath: t.coverPath });
      } else {
        const [row] = await db
          .select()
          .from(episodes)
          .where(and(eq(episodes.id, id.data), eq(episodes.state, 'published')));
        if (!row) return uniformNotFound(reply);
        if (row.coverPath) candidates.push({ kind: 'episode', id: row.id, coverPath: row.coverPath });
        if (row.topicId) {
          const [t] = await db.select().from(topics).where(eq(topics.id, row.topicId));
          if (t?.coverPath) candidates.push({ kind: 'topic', id: t.id, coverPath: t.coverPath });
        }
      }
      const root = resolve(config.mediaDir);
      for (const c of candidates) {
        const jpeg = size === FEED_COVER_SIZE;
        let abs: string;
        if (jpeg) {
          if (!(await ensureFeedCover(config.mediaDir, c.kind, c.id))) continue;
          abs = feedCoverFile(config.mediaDir, c.kind, c.id);
        } else {
          abs = coverFile(config.mediaDir, c.kind, c.id, size as 256 | 512 | 1024);
          try {
            await access(abs);
          } catch {
            continue;
          }
        }
        // o tamanho só entra no ETag fora do padrão: os endereços 512 já compartilhados mantêm o validador
        const tagSrc = `${c.kind}:${c.id}:${c.coverPath}${size === 512 ? '' : `:${size}`}`;
        const tag = createHash('sha256').update(tagSrc).digest('hex').slice(0, 24);
        return serveFile(req, reply, {
          mediaDir: config.mediaDir,
          relPath: relative(root, resolve(abs)),
          etag: `"${tag}"`,
          contentType: jpeg ? 'image/jpeg' : 'image/webp',
          notFound: () => uniformNotFound(reply),
        });
      }
      return uniformNotFound(reply);
    },
  );

  // Qualquer outro caminho/método sob /feed: o mesmo 404 (nunca o 404 padrão, que repete a URL).
  for (const url of ['/feed', '/feed/*']) {
    app.route({
      method: [...ALL_METHODS],
      url,
      ...feedOpts,
      handler: async (_req, reply) => uniformNotFound(reply),
    });
  }

  // ------------------------------------------------------------------ painel (com cookie)

  const auth = { preHandler: app.requireAuth };
  const authJson = { preHandler: [app.requireAuth, requireJsonObject] };

  async function settingsDto(req: FastifyRequest, row: Row | undefined): Promise<FeedSettingsDTO> {
    const base = publicBaseUrl(req, config.publicBaseUrl);
    const dto: FeedSettingsDTO = {
      enabled: !!row?.enabled,
      baseUrl: base,
      baseUrlConfigured: !!config.publicBaseUrl,
    };
    // a URL (com o token) só existe com o feed ligado: desligado, nada do segredo sai da API
    if (row?.enabled && row.token) {
      const list = await db
        .select({ id: topics.id, name: topics.name })
        .from(topics)
        .orderBy(asc(topics.order), asc(topics.name), asc(topics.createdAt));
      dto.urls = {
        all: `${base}/feed/${row.token}/feed.xml`,
        topics: list.map((t) => ({ id: t.id, name: t.name, url: `${base}/feed/${row.token}/tema/${t.id}.xml` })),
      };
    }
    return dto;
  }

  app.get('/api/feed/settings', auth, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return settingsDto(req, await loadSettings(db));
  });

  app.put('/api/feed/settings', authJson, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = feedSettingsInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const { enabled } = parsed.data;
    const now = new Date();
    const fresh = enabled ? generateFeedToken() : null;
    // atômico: ligar cria o token só se ainda não existe; desligar mantém o endereço (religar
    // restaura a mesma URL; "Gerar novo endereço" é que revoga)
    await db
      .insert(feedSettings)
      .values({ id: 1, enabled, token: fresh, tokenCreatedAt: fresh ? now : null, updatedAt: now })
      .onConflictDoUpdate({
        target: feedSettings.id,
        set: {
          enabled,
          token: sql`coalesce(${feedSettings.token}, ${fresh}::text)`,
          tokenCreatedAt: sql`case when ${feedSettings.token} is null and ${fresh}::text is not null then ${now.toISOString()}::timestamptz else ${feedSettings.tokenCreatedAt} end`,
          updatedAt: now,
        },
      });
    return settingsDto(req, await loadSettings(db));
  });

  app.post('/api/feed/regenerate', authJson, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const now = new Date();
    const token = generateFeedToken();
    // o token antigo deixa de valer neste mesmo UPDATE; `enabled` não muda
    await db
      .insert(feedSettings)
      .values({ id: 1, enabled: false, token, tokenCreatedAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: feedSettings.id,
        set: { token, tokenCreatedAt: now, updatedAt: now },
      });
    return settingsDto(req, await loadSettings(db));
  });
}

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from '../app.js';
import type { Config } from '../config.js';
import { seedAdmin } from '../auth/seed.js';
import { runMigrations } from '../db/migrate.js';
import type { Db } from '../db/client.js';
import { episodes } from '../db/schema.js';

// binários estáticos só para dev/testes (produção usa o ffmpeg do sistema via config)
const require = createRequire(import.meta.url);
export const FFMPEG_BIN = require('ffmpeg-static') as string;
export const FFPROBE_BIN = (require('@ffprobe-installer/ffprobe') as { path: string }).path;

const DEFAULT_TEST_DATABASE_URL = 'postgres://podcast:podcast@127.0.0.1:55433/podcast_test';

export async function createTestApp(
  overrides: Partial<Config> = {},
  buildOpts: BuildAppOptions = {},
): Promise<{
  app: FastifyInstance;
  login(): Promise<string>;
  reset(): Promise<void>;
}> {
  const databaseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  await runMigrations(databaseUrl);
  const mediaDir = await mkdtemp(join(tmpdir(), 'appodcast-media-'));
  const config: Config = {
    databaseUrl,
    mediaDir,
    sessionSecret: 'segredo-de-teste-com-32-caracteres!!',
    adminUsername: 'admin',
    adminPassword: 'senha-de-teste',
    port: 0,
    ffmpegPath: FFMPEG_BIN,
    ffprobePath: FFPROBE_BIN,
    logLevel: 'silent',
    trustProxy: false,
    loginRateLimitMax: 5,
    loginRateLimitWindowMs: 60_000,
    feedRateLimitMax: 30,
    feedRateLimitWindowMs: 600_000,
    ttsTimeoutMs: 120_000,
    ...overrides,
  };
  const app = await buildApp(config, buildOpts);
  app.addHook('onClose', async () => {
    await rm(mediaDir, { recursive: true, force: true });
  });

  return {
    app,
    async login() {
      await seedAdmin(app.db, config);
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: config.adminUsername, password: config.adminPassword },
      });
      if (res.statusCode !== 200) throw new Error(`login() falhou: ${res.statusCode} ${res.body}`);
      const set = res.headers['set-cookie'];
      const raw = Array.isArray(set) ? set[0] : set;
      return String(raw).split(';')[0]!;
    },
    async reset() {
      await app.db.execute(
        sql`TRUNCATE TABLE listen_stats, listen_batches, progress, uploads, episodes, topics, sessions, users, feed_settings RESTART IDENTITY CASCADE`,
      );
    },
  };
}

/**
 * Insere um episódio direto no banco (o upload só chega na Task 6). Com `withAudio`,
 * grava um arquivo qualquer em mediaDir/audio/<id>.mp3 e preenche audioPath.
 */
export async function insertEpisode(
  db: Db,
  overrides: Partial<typeof episodes.$inferInsert> = {},
  opts: { mediaDir?: string; withAudio?: boolean } = {},
): Promise<typeof episodes.$inferSelect> {
  const id = overrides.id ?? randomUUID();
  let audioPath = overrides.audioPath ?? null;
  if (opts.withAudio && opts.mediaDir) {
    audioPath = `audio/${id}.mp3`;
    await mkdir(join(opts.mediaDir, 'audio'), { recursive: true });
    await writeFile(join(opts.mediaDir, audioPath), Buffer.from('audio-falso'));
  }
  const [row] = await db
    .insert(episodes)
    .values({ title: 'Episódio', state: 'published', ...overrides, id, audioPath })
    .returning();
  return row!;
}

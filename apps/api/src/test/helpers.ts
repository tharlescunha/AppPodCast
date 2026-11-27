import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import { seedAdmin } from '../auth/seed.js';
import { runMigrations } from '../db/migrate.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://podcast:podcast@127.0.0.1:55433/podcast_test';

export async function createTestApp(overrides: Partial<Config> = {}): Promise<{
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
    ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
    ffprobePath: process.env.FFPROBE_PATH ?? 'ffprobe',
    logLevel: 'silent',
    trustProxy: false,
    loginRateLimitMax: 5,
    loginRateLimitWindowMs: 60_000,
    ...overrides,
  };
  const app = await buildApp(config);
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
        sql`TRUNCATE TABLE progress, uploads, episodes, topics, sessions, users RESTART IDENTITY CASCADE`,
      );
    },
  };
}

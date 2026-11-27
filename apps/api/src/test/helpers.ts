import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import { runMigrations } from '../db/migrate.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://podcast:podcast@127.0.0.1:55433/podcast_test';

export async function createTestApp(): Promise<{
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
  };
  const app = await buildApp(config);
  app.addHook('onClose', async () => {
    await rm(mediaDir, { recursive: true, force: true });
  });

  return {
    app,
    async login() {
      throw new Error('login() é implementado na Task 3');
    },
    async reset() {
      await app.db.execute(
        sql`TRUNCATE TABLE progress, uploads, episodes, topics, sessions, users RESTART IDENTITY CASCADE`,
      );
    },
  };
}

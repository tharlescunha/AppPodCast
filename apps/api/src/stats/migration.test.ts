import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';

const drizzleDir = fileURLToPath(new URL('../../drizzle', import.meta.url));
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgres://podcast:podcast@127.0.0.1:55433/podcast_test';

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

describe('migração 0006 (estatísticas de escuta)', () => {
  const dbName = `podcast_mig6_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin: ReturnType<typeof postgres>;
  let oldFolder: string;

  beforeAll(async () => {
    admin = postgres(withDatabase(baseUrl, 'postgres'), { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    oldFolder = await mkdtemp(join(tmpdir(), 'appodcast-mig6-'));
    await cp(drizzleDir, oldFolder, { recursive: true });
    const journalPath = join(oldFolder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.tag < '0006');
    expect(journal.entries.length).toBeGreaterThanOrEqual(6);
    await writeFile(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
    await rm(oldFolder, { recursive: true, force: true });
  });

  it('banco com dados: cria as tabelas sem tocar nos dados, é repetível e o tema apagado vira nulo', async () => {
    const url = withDatabase(baseUrl, dbName);
    const old = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(old), { migrationsFolder: oldFolder });
      await old`insert into topics (name) values ('Antigo')`;
      await old`insert into episodes (title, state) values ('Ep', 'published')`;
      const reg = await old`select to_regclass('public.listen_stats') as t`;
      expect(reg[0]!.t).toBeNull();
    } finally {
      await old.end();
    }
    await runMigrations(url);
    await runMigrations(url); // reaplicar é inofensivo (IF NOT EXISTS / DO $$)
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      expect(await sql`select title from episodes`).toHaveLength(1);
      const [topic] = await sql`select id from topics`;
      await sql`insert into listen_stats (day, topic_id, seconds) values ('2026-11-29', ${topic!.id}, 90)`;
      await sql`delete from topics`;
      const rows = await sql`select topic_id, seconds from listen_stats`;
      expect(rows).toEqual([expect.objectContaining({ topic_id: null, seconds: 90 })]);
    } finally {
      await sql.end();
    }
  });

  it('restore de dump novo sobre diário antigo: as tabelas já existem e a migração tolera', async () => {
    const url = withDatabase(baseUrl, dbName);
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await sql`delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)`;
    } finally {
      await sql.end();
    }
    await runMigrations(url);
  });
});

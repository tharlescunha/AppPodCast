import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';

const drizzleDir = fileURLToPath(new URL('../../drizzle', import.meta.url));
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgres://podcast:podcast@127.0.0.1:55433/podcast_test';

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

describe('migração 0005 (favoritos)', () => {
  const dbName = `podcast_mig_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin: ReturnType<typeof postgres>;
  let oldFolder: string;

  beforeAll(async () => {
    admin = postgres(withDatabase(baseUrl, 'postgres'), { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    // pasta de migrações como era antes da 0005: cópia com o diário cortado nas 5 primeiras
    oldFolder = await mkdtemp(join(tmpdir(), 'appodcast-mig-'));
    await cp(drizzleDir, oldFolder, { recursive: true });
    const journalPath = join(oldFolder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.tag < '0005');
    expect(journal.entries.length).toBeGreaterThanOrEqual(5);
    await writeFile(journalPath, JSON.stringify(journal));
  });

  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
    await rm(oldFolder, { recursive: true, force: true });
  });

  it('banco com dados: episódios existentes ficam favorite=false, sem favorited_at, e reaplicar é inofensivo', async () => {
    const url = withDatabase(baseUrl, dbName);
    const old = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(old), { migrationsFolder: oldFolder });
      await old`insert into episodes (title, state) values ('Antigo', 'published')`;
    } finally {
      await old.end();
    }
    await runMigrations(url);
    await runMigrations(url);
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      const rows = await sql`select title, favorite, favorited_at from episodes`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: 'Antigo', favorite: false, favorited_at: null });
      const idx = await sql`select indexdef from pg_indexes where indexname = 'episodes_favorited_at_idx'`;
      expect(idx).toHaveLength(1);
      expect(String(idx[0]!.indexdef)).toMatch(/WHERE/i);
    } finally {
      await sql.end();
    }
  });

  it('a migração tolera colunas já existentes (restore de dump novo sobre diário antigo)', async () => {
    const url = withDatabase(baseUrl, dbName);
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      // diário volta a 5 linhas mas as colunas continuam lá
      await sql`delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)`;
    } finally {
      await sql.end();
    }
    await runMigrations(url);
  });

  it('banco novo: todas as migrações aplicam do zero', async () => {
    const fresh = `${dbName}_f`;
    await admin.unsafe(`create database ${fresh}`);
    try {
      await runMigrations(withDatabase(baseUrl, fresh));
      const sql = postgres(withDatabase(baseUrl, fresh), { max: 1, onnotice: () => {} });
      try {
        const cols = await sql`select column_name, is_nullable, column_default from information_schema.columns
          where table_name = 'episodes' and column_name in ('favorite', 'favorited_at') order by column_name`;
        expect(cols.map((c) => [c.column_name, c.is_nullable])).toEqual([
          ['favorite', 'NO'],
          ['favorited_at', 'YES'],
        ]);
      } finally {
        await sql.end();
      }
    } finally {
      await admin.unsafe(`drop database if exists ${fresh} with (force)`);
    }
  });
});

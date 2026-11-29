import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const episodeStates = ['uploading', 'processing', 'draft', 'published', 'error'] as const;
export const ttsJobStatuses = ['queued', 'running', 'done', 'error'] as const;

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const topics = pgTable('topics', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  coverPath: text('cover_path'),
  order: integer('order').notNull().default(0),
  createdAt: createdAt(),
});

export const episodes = pgTable(
  'episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    topicId: uuid('topic_id').references(() => topics.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    notes: text('notes').notNull().default(''),
    state: text('state', { enum: episodeStates }).notNull().default('uploading'),
    errorMessage: text('error_message'),
    audioPath: text('audio_path'),
    mime: text('mime').notNull().default(''),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    durationSeconds: real('duration_seconds'),
    coverPath: text('cover_path'),
    order: integer('order').notNull().default(0),
    audioVersion: text('audio_version').notNull().default('1'),
    /** Estado a restaurar quando a conversão de um áudio trocado terminar (nulo: `draft`). */
    restoreState: text('restore_state', { enum: ['draft', 'published'] }),
    /** "Ouvir depois": marcado pelo dono; `favoritedAt` ordena a seção (mais recente primeiro). */
    favorite: boolean('favorite').notNull().default(false),
    favoritedAt: timestamp('favorited_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('episodes_topic_id_idx').on(t.topicId),
    index('episodes_state_idx').on(t.state),
    index('episodes_topic_order_idx').on(t.topicId, t.order),
    index('episodes_created_at_idx').on(t.createdAt),
    index('episodes_favorited_at_idx').on(t.favoritedAt).where(sql`${t.favorite}`),
  ],
);

export const uploads = pgTable('uploads', {
  uploadId: uuid('upload_id').primaryKey().defaultRandom(),
  episodeId: uuid('episode_id').references(() => episodes.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  size: bigint('size', { mode: 'number' }).notNull(),
  partCount: integer('part_count').notNull(),
  createdAt: createdAt(),
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
});

export const progress = pgTable('progress', {
  episodeId: uuid('episode_id')
    .primaryKey()
    .references(() => episodes.id, { onDelete: 'cascade' }),
  positionSeconds: real('position_seconds').notNull().default(0),
  completed: boolean('completed').notNull().default(false),
  playCount: integer('play_count').notNull().default(0),
  clientUpdatedAt: bigint('client_updated_at', { mode: 'number' }).notNull().default(0),
  lastPlayedAt: timestamp('last_played_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Feed RSS privado: uma única linha (dono único; id fixo = 1). O token fica em texto puro de
 * propósito: o painel precisa mostrar a URL de novo, e quem lê o banco já controla tudo (sessões,
 * senha, mídia). Sem linha, ou `enabled = false`, o feed responde 404.
 */
export const feedSettings = pgTable(
  'feed_settings',
  {
    id: integer('id').primaryKey().default(1),
    enabled: boolean('enabled').notNull().default(false),
    token: text('token'),
    tokenCreatedAt: timestamp('token_created_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('feed_settings_single_row', sql`${t.id} = 1`)],
);

/**
 * Texto para áudio: um job por episódio gerado a partir de texto (some junto com o episódio).
 * `text` guarda o roteiro original (Markdown) até o job terminar; depois é esvaziado.
 * O worker de conversão só pega o episódio quando o job está `done`.
 */
export const ttsJobs = pgTable(
  'tts_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    episodeId: uuid('episode_id')
      .notNull()
      .unique()
      .references(() => episodes.id, { onDelete: 'cascade' }),
    voice: text('voice').notNull(),
    text: text('text').notNull(),
    totalChunks: integer('total_chunks').notNull().default(0),
    doneChunks: integer('done_chunks').notNull().default(0),
    status: text('status', { enum: ttsJobStatuses }).notNull().default('queued'),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('tts_jobs_status_idx').on(t.status, t.createdAt)],
);

/**
 * Estatísticas de escuta: segundos de ÁUDIO ouvidos por (dia local do aparelho, tema). O tema vira
 * nulo se for apagado (o histórico sobrevive); o episódio nem é guardado. Só números, nada pessoal.
 * Dois índices únicos parciais formam a chave (day, topic_id): NULLs são distintos num único comum.
 */
export const listenStats = pgTable(
  'listen_stats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    day: date('day', { mode: 'string' }).notNull(),
    topicId: uuid('topic_id').references(() => topics.id, { onDelete: 'set null' }),
    seconds: integer('seconds').notNull(),
  },
  (t) => [
    uniqueIndex('listen_stats_day_topic_uq').on(t.day, t.topicId).where(sql`${t.topicId} is not null`),
    uniqueIndex('listen_stats_day_null_uq').on(t.day).where(sql`${t.topicId} is null`),
    check('listen_stats_seconds_nonneg', sql`${t.seconds} >= 0`),
  ],
);

/** Lotes já somados (idempotência de reenvio); ids com mais de 14 dias são apagados a cada escrita. */
export const listenBatches = pgTable('listen_batches', {
  batchId: uuid('batch_id').primaryKey(),
  createdAt: createdAt(),
});

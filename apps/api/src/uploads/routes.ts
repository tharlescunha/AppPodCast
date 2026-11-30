import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { PART_SIZE, uploadCompleteSchema, uploadInitSchema } from '@appodcast/shared';
import { and, eq, lt, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { toEpisodeDTO } from '../episodes/dto.js';
import { episodes, progress, topics, ttsJobs, uploads } from '../db/schema.js';
import { ProbeError, probeAudio } from './probe.js';
import { withEpisodeLock } from './episode-lock.js';
import { repairInterruptedReplacements, swapInAudio, type SwapHandle } from './replace.js';
import {
  assemble,
  ensureUploadDir,
  guardedWriter,
  listParts,
  partPath,
  partSize as statPartSize,
  removeUploadDir,
  uploadDir,
  uploadsRoot,
} from './store.js';

/** Margem sobre PART_SIZE para o bodyLimit da rota de partes (21 MiB). */
export const PART_BODY_LIMIT = PART_SIZE + 1024 * 1024;
const ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Extensões aceitas -> MIME esperado do conteúdo. */
const EXT_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
};
/** Formatos sem conversão ficam em rascunho; wav/flac vão para o worker (Task 8). */
const NEEDS_PROCESSING = new Set(['wav', 'flac']);

const idSchema = z.string().uuid();
/** Estados em que o áudio de um episódio pode ser trocado. */
const REPLACEABLE = new Set(['draft', 'published', 'error']);

function validationError(reply: FastifyReply, error: z.ZodError) {
  return reply.code(422).send({ error: 'validation_error', details: error.flatten() });
}

/** Extensão em minúsculas (sem ponto) se estiver na lista, senão null. */
export function allowedExtension(filename: string): string | null {
  const ext = extname(filename).slice(1).toLowerCase();
  return Object.hasOwn(EXT_MIME, ext) ? ext : null;
}

/** Título padrão: nome do arquivo sem diretório nem extensão, no máximo 200 caracteres. */
export function defaultTitle(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const ext = extname(base);
  const stem = (ext ? base.slice(0, -ext.length) : base).trim();
  const chars = [...stem]
    .filter((c) => c >= ' ' && c !== '\u007f')
    .join('')
    .trim();
  return [...(chars || 'Sem título')].slice(0, 200).join('');
}

function expectedPartSize(size: number, partSize: number, partCount: number, n: number): number {
  return n < partCount - 1 ? partSize : size - partSize * (partCount - 1);
}

/**
 * Remove uploads sem atividade desde `cutoff` (linha + partes) e pastas temporárias
 * órfãs (sem linha no banco) mais antigas que o corte. Retorna os ids removidos.
 */
export async function cleanupAbandonedUploads(
  app: FastifyInstance,
  cutoff: Date = new Date(Date.now() - ABANDON_AFTER_MS),
): Promise<string[]> {
  const { db } = app;
  const { mediaDir } = app.config;
  const removed: string[] = [];
  const stale = await db.select().from(uploads).where(lt(uploads.lastActivityAt, cutoff));
  for (const u of stale) {
    await removeUploadDir(mediaDir, u.uploadId);
    await db.delete(uploads).where(eq(uploads.uploadId, u.uploadId));
    removed.push(u.uploadId);
  }
  let dirs: string[] = [];
  try {
    dirs = await readdir(uploadsRoot(mediaDir));
  } catch {
    // pasta ainda não existe
  }
  if (dirs.length) {
    const live = new Set((await db.select({ id: uploads.uploadId }).from(uploads)).map((r) => r.id));
    for (const name of dirs) {
      if (live.has(name)) continue;
      try {
        const st = await stat(join(uploadsRoot(mediaDir), name));
        if (st.mtime < cutoff) {
          await removeUploadDir(mediaDir, name);
          removed.push(name);
        }
      } catch {
        // sumiu entre o readdir e o stat
      }
    }
  }
  return removed;
}

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;
  const { mediaDir, ffprobePath } = app.config;
  const partSize = app.config.uploadPartSize ?? PART_SIZE;
  const auth = { preHandler: app.requireAuth };
  const completing = new Set<string>();

  // o corpo da parte é entregue como stream cru e gravado direto em disco
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  const runCleanup = async () => {
    try {
      await cleanupAbandonedUploads(app);
    } catch (err) {
      app.log.error({ err }, 'uploads: falha na limpeza de uploads abandonados');
    }
  };
  await runCleanup();
  try {
    // sobras de uma troca de áudio interrompida por queda (backup `.old` do arquivo vivo)
    const kept = await repairInterruptedReplacements(db, mediaDir);
    if (kept.length) app.log.warn({ kept }, 'uploads: backups de troca de áudio sem correspondência mantidos');
  } catch (err) {
    app.log.error({ err }, 'uploads: falha no reparo de trocas de áudio interrompidas');
  }
  const timer = setInterval(() => void runCleanup(), CLEANUP_INTERVAL_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  async function loadUpload(raw: string) {
    const id = idSchema.safeParse(raw);
    if (!id.success) return null;
    const [row] = await db.select().from(uploads).where(eq(uploads.uploadId, id.data));
    return row ?? null;
  }

  app.post('/api/uploads', auth, async (req, reply) => {
    const parsed = uploadInitSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const { filename, size } = parsed.data;
    if (!allowedExtension(filename)) {
      return reply.code(415).send({
        error: 'unsupported_media_type',
        message: `Formato não suportado. Use: ${Object.keys(EXT_MIME).join(', ')}.`,
      });
    }
    const partCount = Math.ceil(size / partSize);
    const [row] = await db.insert(uploads).values({ filename, size, partCount }).returning();
    await ensureUploadDir(mediaDir, row!.uploadId);
    return { uploadId: row!.uploadId, partSize, partCount };
  });

  app.put('/api/uploads/:id/parts/:n', { ...auth, bodyLimit: PART_BODY_LIMIT }, async (req, reply) => {
    const body = req.body;
    const drain = () => {
      if (body instanceof Readable) body.resume();
    };
    const params = req.params as { id: string; n: string };
    const upload = await loadUpload(params.id);
    if (!upload) {
      drain();
      return reply.code(404).send({ error: 'not_found' });
    }
    const n = /^\d+$/.test(params.n) ? Number(params.n) : -1;
    if (!Number.isSafeInteger(n) || n < 0 || n >= upload.partCount) {
      drain();
      return reply.code(422).send({
        error: 'validation_error',
        message: `Número de parte inválido (0 a ${upload.partCount - 1}).`,
      });
    }
    const expected = expectedPartSize(upload.size, partSize, upload.partCount, n);
    const source = body instanceof Readable ? body : Readable.from(Buffer.isBuffer(body) ? [body] : []);

    await ensureUploadDir(mediaDir, upload.uploadId);
    const tmp = `${partPath(mediaDir, upload.uploadId, n)}.${randomUUID()}.tmp`;
    let received = 0;
    const wrongSize = () =>
      reply.code(422).send({ error: 'invalid_part_size', expected, message: 'Tamanho da parte incorreto.' });
    // Grava em streaming. Em excesso, continua drenando sem gravar (destruir o stream da
    // requisição derrubaria o socket antes da resposta), até um teto de segurança.
    const out = guardedWriter(tmp);
    try {
      // destroyOnReturn:false: sair do laço não pode destruir o stream da requisição
      for await (const chunk of source.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        received += chunk.length;
        if (received > expected) {
          if (received > PART_BODY_LIMIT) break;
          continue;
        }
        await out.write(chunk);
      }
      await out.end();
    } catch (err) {
      out.destroy();
      await rm(tmp, { force: true });
      source.resume();
      // pasta do upload removida durante o envio (DELETE/limpeza): o upload não existe mais
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return reply.code(410).send({ error: 'upload_gone', message: 'O upload não existe mais.' });
      }
      throw err;
    }
    if (received > PART_BODY_LIMIT) source.resume();
    if (received !== expected) {
      await rm(tmp, { force: true });
      return wrongSize();
    }
    // rename atômico: reenviar a mesma parte sobrescreve
    await rename(tmp, partPath(mediaDir, upload.uploadId, n));
    await db.update(uploads).set({ lastActivityAt: new Date() }).where(eq(uploads.uploadId, upload.uploadId));
    return { received: n };
  });

  app.get('/api/uploads/:id', auth, async (req, reply) => {
    const upload = await loadUpload((req.params as { id: string }).id);
    if (!upload) return reply.code(404).send({ error: 'not_found' });
    const parts = (await listParts(mediaDir, upload.uploadId)).filter((n) => n < upload.partCount);
    return { receivedParts: parts, partCount: upload.partCount };
  });

  app.delete('/api/uploads/:id', auth, async (req, reply) => {
    const upload = await loadUpload((req.params as { id: string }).id);
    if (!upload) return reply.code(404).send({ error: 'not_found' });
    await removeUploadDir(mediaDir, upload.uploadId);
    await db.delete(uploads).where(eq(uploads.uploadId, upload.uploadId));
    return reply.code(204).send();
  });

  /** 404 (episódio não existe) ou 409 (em conversão/enviando); null se o estado permite trocar. */
  function replaceRefusal(reply: FastifyReply, state: string | null) {
    if (state === null) {
      return reply.code(404).send({ error: 'episode_not_found', message: 'O episódio não existe mais.' });
    }
    if (!REPLACEABLE.has(state)) {
      return reply.code(409).send({
        error: 'episode_busy',
        message: 'O episódio está em conversão ou em envio. Tente de novo quando terminar.',
      });
    }
    return null;
  }

  /**
   * Troca o áudio de um episódio em UMA transação: a linha fica travada (`for update`) e é
   * revalidada; episódio, progresso, job de voz e linha do upload mudam juntos; o arquivo entra
   * por último (rename atômico) e só o commit fica depois dele. Falha em qualquer ponto desfaz o
   * banco (rollback) e o arquivo (`handle.rollback`). O arquivo antigo só sai depois do commit.
   */
  async function replaceAudioLocked(a: {
    uploadId: string;
    episodeId: string;
    resetProgress: boolean;
    assembled: string;
    ext: string;
    mime: string;
    durationSeconds: number | null;
    audioVersion: string;
    size: number;
  }): Promise<{ dto: ReturnType<typeof toEpisodeDTO> } | { refusal: string | null }> {
    const newRel = `audio/${a.episodeId}.${a.ext}`;
    let handle: SwapHandle | null = null;
    let committed: { refusal: string | null } | { row: typeof episodes.$inferSelect };
    try {
      committed = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(episodes).where(eq(episodes.id, a.episodeId)).for('update');
        if (!locked) return { refusal: null };
        if (!REPLACEABLE.has(locked.state)) return { refusal: locked.state };
        const needsProcessing = NEEDS_PROCESSING.has(a.ext);
        // como o retry: um episódio em erro volta ao estado lembrado (restore_state), não a rascunho
        const prior = (locked.state === 'error' ? (locked.restoreState ?? 'draft') : locked.state) as 'draft' | 'published';
        const [row] = await tx
          .update(episodes)
          .set({
            audioPath: newRel,
            mime: a.mime,
            sizeBytes: a.size,
            durationSeconds: a.durationSeconds,
            audioVersion: a.audioVersion,
            state: needsProcessing ? 'processing' : prior,
            restoreState: needsProcessing ? prior : null,
            errorMessage: null,
            updatedAt: new Date(),
          })
          .where(eq(episodes.id, a.episodeId))
          .returning();
        if (a.resetProgress) {
          // reset gravado (não apagado): o pull do PWA só vê linhas que o servidor devolve, então
          // uma linha removida nunca limparia a cópia local. Mesma semântica de POST /progress/:id/reset
          const nowMs = Date.now();
          await tx
            .update(progress)
            .set({
              positionSeconds: 0,
              completed: false,
              clientUpdatedAt: sql`greatest(${nowMs}::bigint, ${progress.clientUpdatedAt})`,
              lastPlayedAt: new Date(nowMs),
            })
            .where(eq(progress.episodeId, a.episodeId));
        } else if (a.durationSeconds !== null) {
          // a posição guardada nunca passa do fim do áudio novo
          await tx
            .update(progress)
            .set({ positionSeconds: sql`least(${progress.positionSeconds}, ${a.durationSeconds}::real)` })
            .where(eq(progress.episodeId, a.episodeId));
        }
        // job de voz que não terminou (episódio de texto em erro) deixaria o worker de conversão
        // esperando para sempre: o áudio novo substitui o que o job produziria
        await tx.delete(ttsJobs).where(and(eq(ttsJobs.episodeId, a.episodeId), ne(ttsJobs.status, 'done')));
        handle = await swapInAudio(mediaDir, a.assembled, newRel, locked.audioPath);
        await tx.delete(uploads).where(eq(uploads.uploadId, a.uploadId));
        return { row: row! };
      });
    } catch (err) {
      const h = handle as SwapHandle | null;
      // sem `handle` a troca de arquivos não chegou a acontecer (ou se desfez sozinha)
      if (!h) throw err;
      // a transação lançou, mas o COMMIT pode ter sido aplicado (ex.: conexão caiu ao confirmar):
      // a linha do upload, apagada na mesma transação, diz o que aconteceu
      const outcome = await commitOutcome(a.uploadId, a.episodeId, newRel, a.audioVersion);
      if (outcome === 'unknown') {
        // não dá para saber: não apaga nada (o backup fica para o reparo da partida)
        app.log.error({ err, episodeId: a.episodeId }, 'uploads: resultado da troca de áudio desconhecido');
        throw err;
      }
      if (outcome === 'rolled-back') {
        try {
          await h.rollback();
        } catch (undoErr) {
          app.log.error({ err: undoErr, episodeId: a.episodeId }, 'uploads: falha ao desfazer a troca de áudio');
        }
        throw err;
      }
      app.log.warn({ err, episodeId: a.episodeId }, 'uploads: commit da troca de áudio confirmado após erro');
      committed = outcome.row ? { row: outcome.row } : { refusal: null };
    }
    if ('refusal' in committed) return { refusal: committed.refusal ?? null };
    try {
      await (handle as SwapHandle | null)?.finalize();
    } catch (err) {
      app.log.error({ err, episodeId: a.episodeId }, 'uploads: falha ao apagar o áudio antigo');
    }
    try {
      await removeUploadDir(mediaDir, a.uploadId);
    } catch (err) {
      app.log.error({ err, uploadId: a.uploadId }, 'uploads: falha ao remover partes temporárias');
    }
    const [prog] = await db.select().from(progress).where(eq(progress.episodeId, a.episodeId));
    const [topic] = committed.row.topicId
      ? await db.select({ c: topics.coverPath }).from(topics).where(eq(topics.id, committed.row.topicId))
      : [];
    return { dto: toEpisodeDTO(committed.row, prog ?? null, topic?.c ?? null) };
  }

  /**
   * Depois de uma exceção na transação da troca: o COMMIT foi aplicado ('committed', com a linha
   * atual do episódio, ou sem ela se o episódio já sumiu), não foi ('rolled-back') ou não deu para
   * ler o banco ('unknown'; 3 tentativas curtas). A linha do upload só some junto com o commit.
   */
  async function commitOutcome(
    uploadId: string,
    episodeId: string,
    newRel: string,
    audioVersion: string,
  ): Promise<'rolled-back' | 'unknown' | { row: typeof episodes.$inferSelect | null }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const [u] = await db.select({ id: uploads.uploadId }).from(uploads).where(eq(uploads.uploadId, uploadId));
        if (u) return 'rolled-back';
        const [ep] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
        if (!ep) return { row: null };
        return ep.audioPath === newRel && ep.audioVersion === audioVersion ? { row: ep } : 'rolled-back';
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    return 'unknown';
  }

  // exclusão por episódio no processo: troca (da trava até apagar o backup) e a etapa final do worker
  const replaceAudio = (a: Parameters<typeof replaceAudioLocked>[0]) =>
    withEpisodeLock(a.episodeId, () => replaceAudioLocked(a));

  app.post('/api/uploads/:id/complete', auth, async (req, reply) => {
    const body = uploadCompleteSchema.safeParse(req.body ?? {});
    if (!body.success) return validationError(reply, body.error);
    const upload = await loadUpload((req.params as { id: string }).id);
    if (!upload) return reply.code(404).send({ error: 'not_found' });
    if (completing.has(upload.uploadId)) {
      return reply.code(409).send({ error: 'in_progress', message: 'Upload já está sendo concluído.' });
    }
    completing.add(upload.uploadId);
    const assembled = join(uploadDir(mediaDir, upload.uploadId), 'assembled.tmp');
    let finalPath: string | null = null;
    try {
      const missing: number[] = [];
      for (let n = 0; n < upload.partCount; n++) {
        const size = await statPartSize(mediaDir, upload.uploadId, n);
        if (size !== expectedPartSize(upload.size, partSize, upload.partCount, n)) missing.push(n);
      }
      if (missing.length) {
        return reply
          .code(409)
          .send({ error: 'incomplete', missingParts: missing, message: 'Faltam partes do arquivo.' });
      }

      const replaceId = body.data.replaceEpisodeId;
      if (replaceId) {
        // verificação barata antes de montar o arquivo; refeita sob trava na transação. Em 404/409
        // a linha do upload é mantida: o cliente pode tentar de novo quando o episódio estiver livre
        const [target] = await db
          .select({ state: episodes.state })
          .from(episodes)
          .where(eq(episodes.id, replaceId));
        const refusal = replaceRefusal(reply, target?.state ?? null);
        if (refusal) return refusal;
      }

      const ext = allowedExtension(upload.filename)!;
      const { sha1, size } = await assemble(mediaDir, upload.uploadId, assembled, upload.partCount);

      let probe;
      try {
        if (size !== upload.size) throw new ProbeError('Tamanho do arquivo não confere.');
        probe = await probeAudio(assembled, ffprobePath);
        if (probe.mime !== EXT_MIME[ext]) {
          throw new ProbeError('O conteúdo do arquivo não corresponde à extensão.');
        }
      } catch (err) {
        if (!(err instanceof ProbeError)) throw err;
        // dados inválidos: retentar não adianta, descarta o upload inteiro
        await removeUploadDir(mediaDir, upload.uploadId);
        await db.delete(uploads).where(eq(uploads.uploadId, upload.uploadId));
        return reply.code(422).send({ error: 'invalid_audio', message: err.message });
      }

      if (replaceId) {
        const outcome = await replaceAudio({
          uploadId: upload.uploadId,
          episodeId: replaceId,
          resetProgress: body.data.resetProgress === true,
          assembled,
          ext,
          mime: probe.mime,
          durationSeconds: probe.durationSeconds,
          audioVersion: sha1.slice(0, 12),
          size,
        });
        if ('refusal' in outcome) return replaceRefusal(reply, outcome.refusal)!;
        return outcome.dto;
      }

      const episodeId = randomUUID();
      const audioPath = `audio/${episodeId}.${ext}`;
      finalPath = join(mediaDir, audioPath);
      await mkdir(join(mediaDir, 'audio'), { recursive: true });
      await rename(assembled, finalPath);
      // episódio e remoção da linha do upload na mesma transação: um retry de complete
      // (após falha na limpeza ou queda) encontra 404 em vez de criar um segundo episódio
      const row = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(episodes)
          .values({
            id: episodeId,
            title: body.data.title?.trim() || defaultTitle(upload.filename),
            state: NEEDS_PROCESSING.has(ext) ? 'processing' : 'draft',
            audioPath,
            mime: probe.mime,
            sizeBytes: size,
            durationSeconds: probe.durationSeconds,
            audioVersion: sha1.slice(0, 12),
            topicId: null,
            order: 0,
          })
          .returning();
        await tx.delete(uploads).where(eq(uploads.uploadId, upload.uploadId));
        return created!;
      });
      finalPath = null; // gravado: não remover no finally
      try {
        await removeUploadDir(mediaDir, upload.uploadId);
      } catch (err) {
        // best-effort: sobras são varridas pela limpeza de órfãos
        app.log.error({ err, uploadId: upload.uploadId }, 'uploads: falha ao remover partes temporárias');
      }
      return toEpisodeDTO(row, null);
    } finally {
      if (finalPath) await rm(finalPath, { force: true });
      await rm(assembled, { force: true });
      completing.delete(upload.uploadId);
    }
  });
}

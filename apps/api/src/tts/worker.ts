import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { and, asc, eq } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { episodes, ttsJobs } from '../db/schema.js';
import { chunkText } from './chunker.js';
import { TtsError, createTtsClient, type TtsClient } from './client.js';
import { toSpokenText } from './plain.js';
import { WavError, concatWavs } from './wav.js';

export interface TtsWorkerOptions {
  /** Intervalo entre varreduras da fila (padrão 5 s). 0 desliga o laço automático (só runOnce). */
  intervalMs?: number;
  /** Cliente do serviço de voz (padrão: criado a partir de TTS_URL / TTS_TIMEOUT_MS). */
  client?: TtsClient;
  /** Silêncio entre blocos, em ms (padrão 350). */
  silenceMs?: number;
  /** Tamanho máximo de cada bloco de texto enviado ao serviço (padrão 1000). */
  maxChunkChars?: number;
}

export interface TtsWorker {
  stop(): Promise<void>;
  /** Processa no máximo um job; devolve quantos foram processados (0 ou 1). */
  runOnce(): Promise<number>;
}

class JobError extends Error {}
class AbortedError extends Error {}
/** O episódio (e, em cascata, o job) foi apagado durante o trabalho. */
class CancelledError extends Error {}

const MSG_UNAVAILABLE =
  'O serviço de voz não respondeu. Verifique se ele está no ar (docker compose --profile tts up -d) e tente de novo.';

/**
 * Worker de texto para áudio. Uma fila persistente na tabela `tts_jobs` (`queued -> running ->
 * done | error`), um job por vez. Cada job: texto -> texto falado -> blocos -> serviço de voz ->
 * WAVs temporários -> um WAV em `audio/<id>.wav`, que o worker de conversão existente transforma
 * em m4a. Texto e título nunca vão para o log (só ids e erros genéricos).
 */
export function startTtsWorker(db: Db, config: Config, opts: TtsWorkerOptions = {}): TtsWorker {
  const intervalMs = opts.intervalMs ?? 5000;
  const silenceMs = opts.silenceMs ?? 350;
  const maxChunkChars = opts.maxChunkChars ?? 1000;
  const client =
    opts.client ?? createTtsClient({ url: config.ttsUrl, timeoutMs: config.ttsTimeoutMs });
  let stopped = false;
  let current: AbortController | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | null = null;

  /**
   * Job `running` encontrado com o worker ocioso é órfão (processo reiniciado ou falha ao gravar o
   * erro): volta para a fila. Seguro porque há um único worker e processOne é serializado.
   */
  async function requeueOrphans(): Promise<void> {
    await db
      .update(ttsJobs)
      .set({ status: 'queued', doneChunks: 0, updatedAt: new Date() })
      .where(eq(ttsJobs.status, 'running'));
  }

  /**
   * Varredura na partida: apaga sobras de `<mediaDir>/tmp/tts/*` de execuções anteriores (queda do
   * processo, disco cheio). Só mexe dentro de tmp/tts e poupa o diretório de job `running`.
   * Premissa: UM worker por instalação; no boot nenhum job está de fato rodando (os `running`
   * órfãos são recolocados na fila e têm o próprio diretório recriado ao serem processados).
   */
  async function sweepTmp(): Promise<void> {
    try {
      const root = join(config.mediaDir, 'tmp', 'tts');
      const entries = await readdir(root).catch(() => [] as string[]);
      if (entries.length === 0) return;
      const running = await db.select({ id: ttsJobs.id }).from(ttsJobs).where(eq(ttsJobs.status, 'running'));
      const keep = new Set(running.map((r) => r.id));
      for (const name of entries) {
        if (keep.has(name)) continue;
        await rm(join(root, name), { recursive: true, force: true });
      }
    } catch {
      console.error('tts worker: falha na varredura de tmp/tts');
    }
  }

  async function processOne(): Promise<number> {
    if (stopped) return 0;
    await requeueOrphans();
    const [next] = await db
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(eq(ttsJobs.status, 'queued'))
      .orderBy(asc(ttsJobs.createdAt), asc(ttsJobs.id))
      .limit(1);
    if (!next) return 0;
    // claim idempotente: só quem vê `queued` leva o job
    const [job] = await db
      .update(ttsJobs)
      .set({ status: 'running', error: null, updatedAt: new Date() })
      .where(and(eq(ttsJobs.id, next.id), eq(ttsJobs.status, 'queued')))
      .returning();
    if (!job) return 0;

    const dir = join(config.mediaDir, 'tmp', 'tts', job.id);
    const finalRel = `audio/${job.episodeId}.wav`;
    const finalPath = join(config.mediaDir, finalRel);
    const abort = new AbortController();
    current = abort;
    let delivered = false;

    const stillRunning = async (patch: Partial<typeof ttsJobs.$inferInsert>) => {
      const rows = await db
        .update(ttsJobs)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(ttsJobs.id, job.id), eq(ttsJobs.status, 'running')))
        .returning({ id: ttsJobs.id });
      if (rows.length === 0) throw new CancelledError();
    };

    try {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      if (!client.enabled) {
        throw new JobError(
          'O serviço de voz não está habilitado. Habilite com: docker compose --profile tts up -d --build',
        );
      }
      const chunks = chunkText(toSpokenText(job.text), { maxChars: maxChunkChars });
      if (chunks.length === 0) throw new JobError('O texto não tem nada para ser falado.');
      await stillRunning({ totalChunks: chunks.length, doneChunks: 0 });

      const paths: string[] = [];
      for (const [i, chunk] of chunks.entries()) {
        if (stopped) throw new AbortedError();
        let wav: Buffer;
        try {
          wav = await client.synthesize(chunk, job.voice, abort.signal);
        } catch (err) {
          if (err instanceof TtsError && err.kind === 'aborted') throw new AbortedError();
          throw err;
        }
        const p = join(dir, `${i}.wav`);
        await writeFile(p, wav);
        paths.push(p);
        await stillRunning({ doneChunks: i + 1 });
      }

      const merged = join(dir, 'out.wav');
      await concatWavs(paths, merged, { silenceMs });
      await mkdir(dirname(finalPath), { recursive: true });
      await rename(merged, finalPath);
      delivered = true;
      const { size } = await stat(finalPath);
      // entrega: job concluído + episódio apontando para o WAV, atomicamente; quem converte é o
      // worker de conversão (o episódio continua `processing`)
      const ok = await db.transaction(async (tx) => {
        const j = await tx
          .update(ttsJobs)
          .set({ status: 'done', text: '', updatedAt: new Date() })
          .where(and(eq(ttsJobs.id, job.id), eq(ttsJobs.status, 'running')))
          .returning({ id: ttsJobs.id });
        if (j.length === 0) return false;
        const e = await tx
          .update(episodes)
          .set({ audioPath: finalRel, mime: 'audio/wav', sizeBytes: size, updatedAt: new Date() })
          .where(and(eq(episodes.id, job.episodeId), eq(episodes.state, 'processing')))
          .returning({ id: episodes.id });
        return e.length > 0;
      });
      if (!ok) throw new CancelledError();
      delivered = false; // gravado: não remover
    } catch (err) {
      if (delivered) await rm(finalPath, { force: true }).catch(() => {});
      if (err instanceof CancelledError) return 1;
      if (err instanceof AbortedError) {
        // parada do processo: o job fica retomável
        await db
          .update(ttsJobs)
          .set({ status: 'queued', doneChunks: 0, updatedAt: new Date() })
          .where(and(eq(ttsJobs.id, job.id), eq(ttsJobs.status, 'running')))
          .catch(() => {});
        return 0;
      }
      let message: string;
      if (err instanceof JobError) message = err.message;
      else if (err instanceof TtsError) {
        message =
          err.kind === 'unavailable'
            ? MSG_UNAVAILABLE
            : err.kind === 'rejected'
              ? 'O serviço de voz recusou um trecho do texto.'
              : 'O serviço de voz falhou ao gerar o áudio. Tente de novo.';
      } else if (err instanceof WavError) {
        message = 'O serviço de voz devolveu um áudio incompatível.';
      } else {
        message = 'Falha ao gerar o áudio a partir do texto.';
        // só o tipo do erro (nunca texto, título ou mensagem)
        console.error('tts worker: erro inesperado', job.id, (err as Error)?.name ?? 'Error');
      }
      try {
        await db.transaction(async (tx) => {
          await tx
            .update(ttsJobs)
            .set({ status: 'error', error: message, updatedAt: new Date() })
            .where(and(eq(ttsJobs.id, job.id), eq(ttsJobs.status, 'running')));
          await tx
            .update(episodes)
            .set({ state: 'error', errorMessage: message, updatedAt: new Date() })
            .where(and(eq(episodes.id, job.episodeId), eq(episodes.state, 'processing')));
        });
      } catch {
        console.error('tts worker: falha ao registrar erro do job', job.id);
      }
    } finally {
      current = null;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    return 1;
  }

  function runOnce(): Promise<number> {
    // serializa: no máximo um job por vez, mesmo com tick e chamada manual juntos
    const next = chain.then(() => processOne());
    chain = next.catch(() => {});
    return next.catch((err) => {
      console.error('tts worker: erro inesperado', (err as Error)?.name ?? 'Error');
      return 0;
    });
  }

  // antes de qualquer claim: runOnce encadeia em `chain`
  chain = sweepTmp();

  const tick = () => {
    if (stopped) return;
    void runOnce().finally(() => {
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
        timer.unref();
      }
    });
  };
  if (intervalMs > 0) {
    timer = setTimeout(tick, 0);
    timer.unref();
  }

  return {
    runOnce,
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      current?.abort();
      await chain;
    },
  };
}

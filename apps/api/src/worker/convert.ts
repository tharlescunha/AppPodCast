import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { and, asc, eq, ne, notExists, sql } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { episodes, ttsJobs } from '../db/schema.js';
import { withEpisodeLock } from '../uploads/episode-lock.js';
import { probeAudio } from '../uploads/probe.js';

export interface ConvertWorkerOptions {
  /** Intervalo entre varreduras da fila (padrão 5 s). 0 desliga o laço automático (só runOnce). */
  intervalMs?: number;
  /** Tempo máximo de uma conversão (padrão 30 min). */
  timeoutMs?: number;
}

export interface ConvertWorker {
  stop(): Promise<void>;
  /** Processa no máximo um episódio `processing`; devolve quantos foram processados (0 ou 1). */
  runOnce(): Promise<number>;
}

const STDERR_KEEP = 4000;
const MESSAGE_TAIL = 300;

class ConvertError extends Error {}
class AbortedError extends Error {}

/** Resolve um caminho relativo à pasta de mídia, recusando qualquer saída dela. */
function safeResolve(mediaDir: string, rel: string): string | null {
  const root = resolve(mediaDir);
  const file = resolve(root, rel);
  const r = relative(root, file);
  if (!r || r.startsWith('..') || isAbsolute(r)) return null;
  return file;
}

function sha1File(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const hash = createHash('sha1');
    createReadStream(path)
      .on('error', rej)
      .on('data', (c) => hash.update(c))
      .on('end', () => res(hash.digest('hex')));
  });
}

export function startConvertWorker(
  db: Db,
  config: Config,
  opts: ConvertWorkerOptions = {},
): ConvertWorker {
  const intervalMs = opts.intervalMs ?? 5000;
  const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  let stopped = false;
  let child: ChildProcess | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | null = null;

  function runFfmpeg(src: string, out: string): Promise<void> {
    return new Promise((res, rej) => {
      let stderr = '';
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        child = null;
        if (err) rej(err);
        else res();
      };
      let proc: ChildProcess;
      try {
        proc = spawn(
          config.ffmpegPath,
          ['-y', '-v', 'error', '-i', src, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out],
          { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
        );
      } catch (err) {
        return rej(new ConvertError(`Não foi possível executar o ffmpeg: ${(err as Error).message}`));
      }
      child = proc;
      let timedOut = false;
      const killTimer = setTimeout(() => {
        timedOut = true;
        proc.kill('SIGKILL');
      }, timeoutMs);
      proc.stderr?.on('data', (c: Buffer) => {
        stderr = (stderr + c.toString('utf8')).slice(-STDERR_KEEP);
      });
      proc.on('error', (err) =>
        done(new ConvertError(`Não foi possível executar o ffmpeg: ${err.message}`)),
      );
      proc.on('close', (code, signal) => {
        if (stopped && signal) return done(new AbortedError());
        if (timedOut) return done(new ConvertError('A conversão excedeu o tempo limite.'));
        if (code === 0) return done();
        const tail = stderr.trim().slice(-MESSAGE_TAIL);
        done(new ConvertError(`Falha na conversão do áudio (ffmpeg, código ${code ?? signal}). ${tail}`.trim()));
      });
    });
  }

  async function processOne(): Promise<number> {
    if (stopped) return 0;
    const [ep] = await db
      .select()
      .from(episodes)
      .where(
        and(
          eq(episodes.state, 'processing'),
          // episódio de texto para áudio só entra aqui quando o job de voz terminou (WAV pronto)
          notExists(
            db
              .select({ one: ttsJobs.id })
              .from(ttsJobs)
              .where(and(eq(ttsJobs.episodeId, episodes.id), ne(ttsJobs.status, 'done'))),
          ),
        ),
      )
      .orderBy(asc(episodes.createdAt), asc(episodes.id))
      .limit(1);
    if (!ep) return 0;

    const srcRel = ep.audioPath;
    const src = srcRel ? safeResolve(config.mediaDir, srcRel) : null;
    const finalRel = `audio/${ep.id}.m4a`;
    const finalPath = join(config.mediaDir, finalRel);
    const tmpPath = join(config.mediaDir, 'audio', `${ep.id}.converting.m4a`);
    const cleanup = async () => {
      await rm(tmpPath, { force: true }).catch(() => {});
      if (src !== finalPath) await rm(finalPath, { force: true }).catch(() => {});
    };
    const fail = async (message: string) => {
      await cleanup();
      await db
        .update(episodes)
        .set({ state: 'error', errorMessage: message, updatedAt: new Date() })
        .where(and(eq(episodes.id, ep.id), eq(episodes.state, 'processing')));
    };

    try {
      if (!src || src === finalPath) throw new ConvertError('Arquivo de áudio original não encontrado.');
      await mkdir(dirname(tmpPath), { recursive: true });
      await rm(tmpPath, { force: true });
      await runFfmpeg(src, tmpPath);
      // etapa final (rename da saída + banco) exclusiva por episódio: nunca anda junto com uma troca
      await withEpisodeLock(ep.id, async () => {
        await rename(tmpPath, finalPath);
        const [{ size }, probe, sha] = await Promise.all([
          stat(finalPath),
          probeAudio(finalPath, config.ffprobePath),
          sha1File(finalPath),
        ]);
        const updated = await db
          .update(episodes)
          .set({
            audioPath: finalRel,
            mime: 'audio/mp4',
            sizeBytes: size,
            durationSeconds: probe.durationSeconds,
            audioVersion: sha.slice(0, 12),
            // troca de áudio: volta ao estado de antes (publicado/rascunho); sem troca, rascunho
            state: sql<'draft' | 'published'>`coalesce(${episodes.restoreState}, 'draft')`,
            restoreState: null,
            errorMessage: null,
            updatedAt: new Date(),
          })
          .where(and(eq(episodes.id, ep.id), eq(episodes.state, 'processing')))
          .returning({ id: episodes.id });
        if (updated.length === 0) {
          // episódio apagado (ou alterado) durante a conversão: descarta as saídas
          await cleanup();
          return;
        }
        await rm(src, { force: true }).catch(() => {});
      });
    } catch (err) {
      if (err instanceof AbortedError) {
        await cleanup();
        return 0;
      }
      const message =
        err instanceof ConvertError
          ? err.message
          : `Falha ao converter o áudio: ${(err as Error).message}`.slice(0, 500);
      try {
        await fail(message);
      } catch (dbErr) {
        console.error('convert worker: falha ao registrar erro', dbErr);
      }
    }
    return 1;
  }

  function runOnce(): Promise<number> {
    // serializa: no máximo uma conversão por vez, mesmo com tick e chamada manual juntos
    const next = chain.then(() => processOne());
    chain = next.catch(() => {});
    return next.catch((err) => {
      console.error('convert worker: erro inesperado', err);
      return 0;
    });
  }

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
      child?.kill('SIGKILL');
      await chain;
    },
  };
}

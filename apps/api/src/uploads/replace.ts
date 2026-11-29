import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { episodes } from '../db/schema.js';

/** Sufixo do backup do arquivo vivo durante uma troca de áudio com a mesma extensão. */
export const BACKUP_SUFFIX = '.old';

export interface SwapHandle {
  /** Desfaz a troca (antes do commit): o arquivo vivo volta a ser o anterior. */
  rollback(): Promise<void>;
  /** Depois do commit: apaga o arquivo antigo / o backup (melhor esforço). */
  finalize(): Promise<void>;
}

/** Caminho dentro da pasta de mídia, ou null se escapar dela. */
function inside(mediaDir: string, rel: string): string | null {
  const root = resolve(mediaDir);
  const file = resolve(root, rel);
  const r = relative(root, file);
  if (!r || r.startsWith('..') || isAbsolute(r)) return null;
  return file;
}

/**
 * Coloca o arquivo montado em `newRel` (`audio/<id>.<ext>`) sem nunca deixar o caminho vivo
 * apontando para um arquivo ausente ou parcial.
 *
 * - Extensão diferente (`oldRel !== newRel`): o arquivo novo ganha um nome que nenhum leitor
 *   usa; `finalize` apaga o antigo depois do commit; `rollback` apaga o novo.
 * - Mesma extensão: o vivo é preservado como backup (`<arquivo>.old`, hard link, com cópia como
 *   alternativa) e o novo entra por `rename` atômico por cima dele. Quem já tinha o antigo
 *   aberto segue lendo o inode antigo (Linux). `rollback` devolve o backup; `finalize` o apaga.
 *   Uma queda entre o rename e o commit deixa o backup no disco para o reparo da partida.
 */
export async function swapInAudio(
  mediaDir: string,
  assembledPath: string,
  newRel: string,
  oldRel: string | null,
): Promise<SwapHandle> {
  const finalPath = join(mediaDir, newRel);
  await mkdir(join(mediaDir, 'audio'), { recursive: true });

  if (oldRel !== newRel) {
    await rename(assembledPath, finalPath);
    return {
      rollback: () => rm(finalPath, { force: true }),
      async finalize() {
        const old = oldRel ? inside(mediaDir, oldRel) : null;
        if (old) await rm(old, { force: true });
      },
    };
  }

  const backup = `${finalPath}${BACKUP_SUFFIX}`;
  await rm(backup, { force: true });
  let hasBackup = false;
  try {
    await link(finalPath, backup);
    hasBackup = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      await copyFile(finalPath, backup);
      hasBackup = true;
    }
  }
  try {
    await rename(assembledPath, finalPath);
  } catch (err) {
    if (hasBackup) await rm(backup, { force: true }).catch(() => undefined);
    throw err;
  }
  return {
    async rollback() {
      if (hasBackup) await rename(backup, finalPath);
      else await rm(finalPath, { force: true });
    },
    finalize: () => rm(backup, { force: true }),
  };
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

const BACKUP_NAME = /^([0-9a-f-]{36})\.[a-z0-9]+\.old$/;

/**
 * Reparo na partida: sobras `audio/<id>.<ext>.old` de uma troca interrompida.
 * - episódio sumiu ou usa outro arquivo: o backup é lixo, apaga;
 * - o `audioVersion` do episódio é o do arquivo vivo: a troca foi confirmada, apaga o backup;
 * - é o do backup: a queda foi antes do commit, devolve o backup ao lugar;
 * - nenhum bate: mantém o backup (e devolve os nomes para o registro em log).
 */
export async function repairInterruptedReplacements(db: Db, mediaDir: string): Promise<string[]> {
  const dir = join(mediaDir, 'audio');
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const kept: string[] = [];
  for (const name of names) {
    const m = BACKUP_NAME.exec(name);
    if (!m) continue;
    const backup = join(dir, name);
    const live = join(dir, name.slice(0, -BACKUP_SUFFIX.length));
    const [ep] = await db.select().from(episodes).where(eq(episodes.id, m[1]!));
    if (!ep || ep.audioPath !== `audio/${name.slice(0, -BACKUP_SUFFIX.length)}`) {
      await rm(backup, { force: true });
      continue;
    }
    const liveSha = await sha1File(live).catch(() => null);
    if (liveSha !== null && liveSha.slice(0, 12) === ep.audioVersion) {
      await rm(backup, { force: true });
      continue;
    }
    const backupSha = await sha1File(backup).catch(() => null);
    if (backupSha !== null && backupSha.slice(0, 12) === ep.audioVersion) {
      await rename(backup, live);
      continue;
    }
    kept.push(name);
  }
  return kept;
}

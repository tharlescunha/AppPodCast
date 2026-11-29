import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, copyFile, link, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { episodes } from '../db/schema.js';

/** Sufixo dos backups do arquivo vivo durante uma troca de áudio. */
export const BACKUP_SUFFIX = '.old';

export interface SwapHandle {
  /** Desfaz a troca (antes do commit): o arquivo vivo volta a ser o anterior. */
  rollback(): Promise<void>;
  /** Depois do commit: apaga SÓ o backup desta troca (nome com nonce único). */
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

const errCode = (err: unknown) => (err as NodeJS.ErrnoException).code;

/**
 * Coloca o arquivo montado em `newRel` (`audio/<id>.<ext>`) sem nunca deixar o caminho vivo
 * apontando para um arquivo ausente ou parcial, e sem nunca apagar depois um nome fixo.
 *
 * O arquivo anterior sempre vai para um backup de nome ÚNICO (`<arquivo>.<nonce>.old`, nonce
 * aleatório) ANTES do commit; `finalize` apaga só esse nome e `rollback` o devolve. Assim, quando a
 * transação confirma, o nome antigo já está livre (o worker de conversão ou outra troca podem
 * reutilizá-lo) e nenhuma remoção tardia atinge um arquivo novo.
 *
 * - Extensão diferente: o antigo é movido (rename) para o backup e o novo entra no nome novo.
 * - Mesma extensão: o vivo ganha um backup por hard link (cópia como alternativa) e o novo entra
 *   por `rename` atômico por cima dele: quem já tinha o antigo aberto segue lendo o inode antigo
 *   (Linux) e nunca há instante sem arquivo.
 * Uma queda entre o rename e o commit deixa o backup no disco para o reparo da partida.
 */
export async function swapInAudio(
  mediaDir: string,
  assembledPath: string,
  newRel: string,
  oldRel: string | null,
): Promise<SwapHandle> {
  const finalPath = join(mediaDir, newRel);
  const oldPath = oldRel ? inside(mediaDir, oldRel) : null;
  await mkdir(join(mediaDir, 'audio'), { recursive: true });
  const nonce = randomBytes(6).toString('hex');
  const backup = oldPath ? `${oldPath}.${nonce}${BACKUP_SUFFIX}` : null;
  const sameName = oldRel === newRel;
  let hasBackup = false;

  if (backup && oldPath) {
    if (sameName) {
      try {
        await link(oldPath, backup);
        hasBackup = true;
      } catch (err) {
        if (errCode(err) !== 'ENOENT') {
          await copyFile(oldPath, backup);
          hasBackup = true;
        }
      }
    } else {
      try {
        await rename(oldPath, backup);
        hasBackup = true;
      } catch (err) {
        if (errCode(err) !== 'ENOENT') throw err;
      }
    }
  }
  const undoBackup = async () => {
    if (!hasBackup || !backup || !oldPath) return;
    if (sameName) await rm(backup, { force: true });
    else await rename(backup, oldPath);
  };
  try {
    await rename(assembledPath, finalPath);
  } catch (err) {
    await undoBackup().catch(() => undefined);
    throw err;
  }
  return {
    async rollback() {
      if (sameName) {
        if (hasBackup && backup) await rename(backup, finalPath);
        else await rm(finalPath, { force: true });
      } else {
        await rm(finalPath, { force: true });
        await undoBackup();
      }
    },
    async finalize() {
      if (hasBackup && backup) await rm(backup, { force: true });
    },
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

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BACKUP_NAME = new RegExp(`^(${UUID})\\.([a-z0-9]+)(?:\\.[0-9a-f]{12})?\\.old$`);

/**
 * Reparo na partida: sobras `audio/<id>.<ext>.<nonce>.old` de uma troca interrompida. Cada arquivo é
 * tratado isoladamente (uma entrada ruim nunca interrompe as demais).
 * - episódio sumiu, ou o caminho-base do backup não é o `audioPath` do banco: o backup é lixo, apaga;
 * - o arquivo vivo do `audioPath` sumiu: restaura o backup sem conferir o hash;
 * - o `audioVersion` do banco é o do arquivo vivo: a troca foi confirmada, apaga o backup;
 * - é o do backup: a queda foi antes do commit, devolve o backup ao lugar (por cima do vivo);
 * - nenhum bate: mantém o backup. Devolve os nomes mantidos, para registro em log.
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
    try {
      const baseName = `${m[1]}.${m[2]}`;
      const backup = join(dir, name);
      const live = join(dir, baseName);
      const [ep] = await db.select().from(episodes).where(eq(episodes.id, m[1]!));
      if (!ep || ep.audioPath !== `audio/${baseName}`) {
        await rm(backup, { force: true });
        continue;
      }
      // o caminho do banco não tem arquivo: o backup é o único que existe, restaura sem olhar o hash
      // (cobre `audioVersion` sem hash de conteúdo, como '1' de episódio de texto para áudio)
      if (!(await access(live).then(() => true, () => false))) {
        await rename(backup, live);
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
    } catch {
      kept.push(name);
    }
  }
  return kept;
}

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { join } from 'node:path';

export function uploadsRoot(mediaDir: string): string {
  return join(mediaDir, 'tmp', 'uploads');
}

export function uploadDir(mediaDir: string, uploadId: string): string {
  return join(uploadsRoot(mediaDir), uploadId);
}

export function partPath(mediaDir: string, uploadId: string, n: number): string {
  return join(uploadDir(mediaDir, uploadId), `${n}.part`);
}

export async function ensureUploadDir(mediaDir: string, uploadId: string): Promise<void> {
  await mkdir(uploadDir(mediaDir, uploadId), { recursive: true });
}

export async function removeUploadDir(mediaDir: string, uploadId: string): Promise<void> {
  await rm(uploadDir(mediaDir, uploadId), { recursive: true, force: true });
}

/** Números das partes já gravadas (somente arquivos finais `<n>.part`), em ordem crescente. */
export async function listParts(mediaDir: string, uploadId: string): Promise<number[]> {
  let names: string[];
  try {
    names = await readdir(uploadDir(mediaDir, uploadId));
  } catch {
    return [];
  }
  return names
    .map((name) => /^(\d+)\.part$/.exec(name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
}

export async function partSize(mediaDir: string, uploadId: string, n: number): Promise<number | null> {
  try {
    return (await stat(partPath(mediaDir, uploadId, n))).size;
  } catch {
    return null;
  }
}

export interface AssembleResult {
  sha1: string;
  size: number;
}

/**
 * Concatena as partes 0..partCount-1 em `destPath`, em streaming (um chunk por vez),
 * calculando o sha1 e o tamanho durante a cópia. Em erro remove o destino parcial.
 */
export async function assemble(
  mediaDir: string,
  uploadId: string,
  destPath: string,
  partCount: number,
): Promise<AssembleResult> {
  const out = createWriteStream(destPath);
  const hash = createHash('sha1');
  let size = 0;
  try {
    for (let n = 0; n < partCount; n++) {
      for await (const chunk of createReadStream(partPath(mediaDir, uploadId, n))) {
        hash.update(chunk as Buffer);
        size += (chunk as Buffer).length;
        if (!out.write(chunk)) await once(out, 'drain');
      }
    }
    out.end();
    await finished(out);
  } catch (err) {
    out.destroy();
    await rm(destPath, { force: true });
    throw err;
  }
  return { sha1: hash.digest('hex'), size };
}

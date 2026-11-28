import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

export const COVER_SIZES = [256, 512, 1024] as const;
export type CoverSize = (typeof COVER_SIZES)[number];
export type CoverKind = 'topic' | 'episode';

export const MAX_COVER_BYTES = 10 * 1024 * 1024;
// evita bombas de descompressão (imagem minúscula em bytes, enorme em pixels)
const MAX_INPUT_PIXELS = 100_000_000;

export class InvalidImageError extends Error {
  readonly statusCode = 422;
  constructor(message = 'O arquivo enviado não é uma imagem válida.') {
    super(message);
    this.name = 'InvalidImageError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertId(id: string): void {
  if (!UUID_RE.test(id)) throw new Error('id de capa inválido');
}

export function coverDir(mediaDir: string, kind: CoverKind): string {
  return join(mediaDir, 'covers', kind);
}

export function coverFile(mediaDir: string, kind: CoverKind, id: string, size: CoverSize): string {
  assertId(id);
  return join(coverDir(mediaDir, kind), `${id}-${size}.webp`);
}

/**
 * Decodifica (sharp é o validador) e grava as 3 variantes webp. Nada é gravado se a
 * imagem for inválida: todas as variantes são geradas em memória antes de tocar o disco.
 */
export async function saveCover(
  mediaDir: string,
  kind: CoverKind,
  id: string,
  input: Buffer,
): Promise<void> {
  assertId(id);
  let outputs: Buffer[];
  try {
    outputs = await Promise.all(
      COVER_SIZES.map((size) =>
        sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
          .rotate()
          .resize(size, size, { fit: 'cover' })
          .webp({ quality: 82 })
          .toBuffer(),
      ),
    );
  } catch {
    throw new InvalidImageError();
  }
  const dir = coverDir(mediaDir, kind);
  await mkdir(dir, { recursive: true });
  // grava em arquivo temporário e renomeia, para nunca expor capa pela metade
  await Promise.all(
    COVER_SIZES.map(async (size, i) => {
      const final = coverFile(mediaDir, kind, id, size);
      const tmp = `${final}.tmp`;
      await writeFile(tmp, outputs[i]!);
      await rename(tmp, final);
    }),
  );
}

export async function deleteCovers(mediaDir: string, kind: CoverKind, id: string): Promise<void> {
  await Promise.all(
    COVER_SIZES.map((size) => rm(coverFile(mediaDir, kind, id, size), { force: true })),
  );
}

/**
 * coverPath guarda `covers/<kind>/<id>.<versão>`; a versão (epoch ms) entra na URL para
 * invalidar o cache do navegador quando a capa é trocada.
 */
export function makeCoverPath(kind: CoverKind, id: string): string {
  return `covers/${kind}/${id}.${Date.now()}`;
}

/**
 * Capa do episódio: a própria; senão a do tema (a mesma rota `/api/episodes/:id/cover`, que já
 * cai para a capa do tema no servidor), com versão `t<marca do tema>`. Trocar qualquer uma das
 * capas muda o `v`, invalidando o cache do navegador, do service worker e do download offline.
 */
export function episodeCoverUrl(
  id: string,
  coverPath: string | null | undefined,
  topicCoverPath: string | null | undefined,
): string | null {
  if (coverPath) return coverUrlFor('episode', id, coverPath);
  if (!topicCoverPath) return null;
  const version = topicCoverPath.slice(topicCoverPath.lastIndexOf('.') + 1);
  return `/api/episodes/${id}/cover?size=512&v=${encodeURIComponent(`t${version}`)}`;
}

export function coverUrlFor(
  kind: CoverKind,
  id: string,
  coverPath: string | null | undefined,
): string | null {
  if (!coverPath) return null;
  const version = coverPath.slice(coverPath.lastIndexOf('.') + 1);
  const base = kind === 'topic' ? `/api/topics/${id}/cover` : `/api/episodes/${id}/cover`;
  return `${base}?size=512&v=${encodeURIComponent(version)}`;
}

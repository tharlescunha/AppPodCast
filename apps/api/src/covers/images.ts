import { randomBytes } from 'node:crypto';
import { access, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

export const COVER_SIZES = [256, 512, 1024] as const;
export type CoverSize = (typeof COVER_SIZES)[number];
export type CoverKind = 'topic' | 'episode';
/** Lado da capa jpeg do feed RSS (Apple Podcasts pede quadrado de 1400 a 3000 px). */
export const FEED_COVER_SIZE = 1400;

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

/** Variante jpeg 1400x1400 do feed: `<id>-1400.jpg` (gravada no upload ou, em capas antigas, no 1º pedido). */
export function feedCoverFile(mediaDir: string, kind: CoverKind, id: string): string {
  assertId(id);
  return join(coverDir(mediaDir, kind), `${id}-${FEED_COVER_SIZE}.jpg`);
}

/**
 * Recorte quadrado central 1400x1400 (lanczos3; amplia se a origem for menor), fundo branco no lugar
 * da transparência, jpeg baseline q85 (apps de podcast preferem baseline a progressivo).
 */
function feedJpeg(input: Buffer): Promise<Buffer> {
  return sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(FEED_COVER_SIZE, FEED_COVER_SIZE, { fit: 'cover', position: 'centre', kernel: 'lanczos3' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .jpeg({ quality: 85, progressive: false })
    .toBuffer();
}

/** Escrita atômica (tmp único + rename): nunca expõe arquivo pela metade. */
async function writeAtomic(final: string, data: Buffer): Promise<void> {
  const tmp = `${final}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, final);
}

/**
 * Decodifica (sharp é o validador) e grava as 3 variantes webp mais a jpeg 1400 do feed. Nada é gravado se a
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
  let feedJpg: Buffer;
  try {
    [outputs, feedJpg] = await Promise.all([
      Promise.all(
        COVER_SIZES.map((size) =>
          sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
            .rotate()
            .resize(size, size, { fit: 'cover' })
            .webp({ quality: 82 })
            .toBuffer(),
        ),
      ),
      feedJpeg(input),
    ]);
  } catch {
    throw new InvalidImageError();
  }
  const dir = coverDir(mediaDir, kind);
  await mkdir(dir, { recursive: true });
  // grava em arquivo temporário e renomeia, para nunca expor capa pela metade
  await Promise.all([
    ...COVER_SIZES.map(async (size, i) => {
      const final = coverFile(mediaDir, kind, id, size);
      const tmp = `${final}.tmp`;
      await writeFile(tmp, outputs[i]!);
      await rename(tmp, final);
    }),
    writeAtomic(feedCoverFile(mediaDir, kind, id), feedJpg),
  ]);
}

const lazyJobs = new Map<string, Promise<boolean>>();

/**
 * Garante `<id>-1400.jpg`. Capas enviadas antes desta variante existir só têm os webp: gera a
 * partir do maior (1024, ampliado) no primeiro pedido e guarda em disco (um arquivo por capa,
 * apagado com ela). `link` (e não rename) para nunca sobrescrever uma versão mais nova gravada por
 * um upload concorrente. false = sem capa ou imagem ilegível (o chamador responde o 404 uniforme).
 */
export function ensureFeedCover(mediaDir: string, kind: CoverKind, id: string): Promise<boolean> {
  const final = feedCoverFile(mediaDir, kind, id);
  const running = lazyJobs.get(final);
  if (running) return running;
  const job = (async () => {
    try {
      await access(final);
      return true;
    } catch {
      // segue: gera
    }
    try {
      const jpg = await feedJpeg(await readFile(coverFile(mediaDir, kind, id, 1024)));
      const tmp = `${final}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(tmp, jpg);
      try {
        await link(tmp, final);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      } finally {
        await rm(tmp, { force: true });
      }
      return true;
    } catch {
      return false;
    }
  })().finally(() => lazyJobs.delete(final));
  lazyJobs.set(final, job);
  return job;
}

export async function deleteCovers(mediaDir: string, kind: CoverKind, id: string): Promise<void> {
  await Promise.all([
    ...COVER_SIZES.map((size) => rm(coverFile(mediaDir, kind, id, size), { force: true })),
    rm(feedCoverFile(mediaDir, kind, id), { force: true }),
  ]);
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

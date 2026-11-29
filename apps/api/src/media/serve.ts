import { open, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type ParsedRange =
  | { kind: 'full' }
  | { kind: 'invalid' }
  | { kind: 'range'; start: number; end: number };

/**
 * Interpreta o cabeçalho Range para um arquivo de `size` bytes.
 * - sem Range, ou multi-range (`bytes=0-1,5-6`): responde o arquivo inteiro (200) — a
 *   especificação permite ignorar o Range, e nenhum player precisa de multipart/byteranges;
 * - `bytes=N-M`, `bytes=N-` e `bytes=-N` (sufixo): 206, com M limitado a size-1;
 * - malformado ou insatisfazível: 416.
 */
export function parseRange(header: string | undefined, size: number): ParsedRange {
  if (header === undefined) return { kind: 'full' };
  const m = /^\s*bytes\s*=\s*(.*)$/i.exec(header);
  if (!m) return { kind: 'invalid' };
  const spec = m[1]!.trim();
  if (spec.includes(',')) return { kind: 'full' };
  const parts = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
  if (!parts || (parts[1] === '' && parts[2] === '')) return { kind: 'invalid' };
  const [, a, b] = parts as unknown as [string, string, string];
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return { kind: 'invalid' };
    return { kind: 'range', start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: 'invalid' };
  if (b === '') return { kind: 'range', start, end: size - 1 };
  const end = Number(b);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'invalid' };
  return { kind: 'range', start, end: Math.min(end, size - 1) };
}

/** If-None-Match: lista de etags (fracos ou fortes) ou `*`. */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}

/** Caminho absoluto de `relPath` dentro de `mediaDir`; null se escapar da raiz. */
export function resolveInsideMedia(mediaDir: string, relPath: string): string | null {
  const root = resolve(mediaDir);
  const file = resolve(root, relPath);
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return file;
}

export interface ServeFileOptions {
  /** Raiz da mídia (config.mediaDir) e caminho relativo do arquivo dentro dela. */
  mediaDir: string;
  relPath: string;
  /** ETag forte já entre aspas. */
  etag: string;
  contentType: string;
  /** Resposta 404 do chamador (arquivo ausente/fora da raiz): cada rota mantém o seu formato. */
  notFound: () => FastifyReply | Promise<FastifyReply>;
  /**
   * Chamado quando o open falha com ENOENT (o arquivo pode ter sido trocado entre a leitura do banco
   * e o open): devolve o alvo atual (releitura da linha) para UMA nova tentativa, ou null para desistir.
   */
  onMissing?: () => Promise<Pick<ServeFileOptions, 'relPath' | 'etag' | 'contentType'> | null>;
}

/**
 * Entrega um arquivo com a semântica que players precisam: Accept-Ranges, ETag, 304
 * (If-None-Match), 206/416 (Range), If-Range, HEAD e ENOENT tratado. Usada tanto pela rota
 * com cookie quanto pelo feed RSS, para que ambas se comportem de forma idêntica.
 *
 * If-Range (RFC 9110 13.1.5): com Range + If-Range, o Range só vale se o validador casar,
 * por comparação forte, com o ETag atual. ETag fraco (W/) ou data HTTP nunca casam (não
 * emitimos Last-Modified); sem casar, o Range é ignorado e vai o corpo inteiro (200).
 * If-Range sem Range é ignorado. Evita emendar bytes de versões diferentes do arquivo.
 */
export async function serveFile(
  req: FastifyRequest,
  reply: FastifyReply,
  o: ServeFileOptions,
): Promise<FastifyReply> {
  let target = { relPath: o.relPath, etag: o.etag, contentType: o.contentType };
  let fh: FileHandle | null = null;
  for (let attempt = 0; ; attempt++) {
    const file = resolveInsideMedia(o.mediaDir, target.relPath);
    if (!file) return o.notFound();
    try {
      fh = await open(file, 'r');
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || !o.onMissing || attempt >= 2) return o.notFound();
      const next = await o.onMissing();
      if (!next) return o.notFound();
      target = next;
    }
  }
  // um único descritor: tamanho, Content-Range e bytes saem do mesmo arquivo, então uma troca por
  // rename no meio da requisição nunca mistura o Content-Length de um arquivo com o corpo de outro
  let size: number;
  try {
    const st = await fh.stat();
    if (!st.isFile()) {
      await fh.close();
      return o.notFound();
    }
    size = st.size;
  } catch {
    await fh.close().catch(() => undefined);
    return o.notFound();
  }
  const handle = fh;
  const done = <T>(r: T): T => {
    void handle.close().catch(() => undefined);
    return r;
  };

  const etag = target.etag;
  reply
    .header('Accept-Ranges', 'bytes')
    .header('ETag', etag)
    .header('Cache-Control', 'private, max-age=0, must-revalidate')
    .header('Content-Type', target.contentType);

  if (etagMatches(req.headers['if-none-match'], etag)) return done(reply.code(304).send());

  const ifRange = req.headers['if-range'];
  const rangeHeader =
    req.headers.range !== undefined &&
    ifRange !== undefined &&
    (typeof ifRange !== 'string' || ifRange.trim() !== etag)
      ? undefined
      : req.headers.range;
  const range = parseRange(rangeHeader, size);
  if (range.kind === 'invalid') {
    return done(reply.code(416).header('Content-Range', `bytes */${size}`).send());
  }

  let start = 0;
  let end = size - 1;
  if (range.kind === 'range') {
    ({ start, end } = range);
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  const length = size === 0 ? 0 : end - start + 1;
  reply.header('Content-Length', length);

  // HEAD / arquivo vazio: um stream vazio preserva o Content-Length (send() sem corpo o zera)
  if (req.method === 'HEAD' || length === 0) return done(reply.send(Readable.from([])));

  const stream = handle.createReadStream({ start, end, autoClose: true });
  // erro de leitura (arquivo sumiu no meio) ou cliente que desistiu: sem exceção solta
  stream.on('error', () => stream.destroy());
  reply.raw.once('close', () => stream.destroy());
  return reply.send(stream);
}

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { isAbsolute, relative, resolve } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { episodes } from "../db/schema.js";

const idSchema = z.string().uuid();

type ParsedRange =
  | { kind: "full" }
  | { kind: "invalid" }
  | { kind: "range"; start: number; end: number };

/**
 * Interpreta o cabeçalho Range para um arquivo de `size` bytes.
 * - sem Range, ou multi-range (`bytes=0-1,5-6`): responde o arquivo inteiro (200) — a
 *   especificação permite ignorar o Range, e nenhum player precisa de multipart/byteranges;
 * - `bytes=N-M`, `bytes=N-` e `bytes=-N` (sufixo): 206, com M limitado a size-1;
 * - malformado ou insatisfazível: 416.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ParsedRange {
  if (header === undefined) return { kind: "full" };
  const m = /^\s*bytes\s*=\s*(.*)$/i.exec(header);
  if (!m) return { kind: "invalid" };
  const spec = m[1]!.trim();
  if (spec.includes(",")) return { kind: "full" };
  const parts = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
  if (!parts || (parts[1] === "" && parts[2] === ""))
    return { kind: "invalid" };
  const [, a, b] = parts as unknown as [string, string, string];
  if (a === "") {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0)
      return { kind: "invalid" };
    return { kind: "range", start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "invalid" };
  if (b === "") return { kind: "range", start, end: size - 1 };
  const end = Number(b);
  if (!Number.isSafeInteger(end) || end < start) return { kind: "invalid" };
  return { kind: "range", start, end: Math.min(end, size - 1) };
}

/** If-None-Match: lista de etags (fracos ou fortes) ou `*`. */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

export async function audioRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;

  // GET também atende HEAD (Fastify expõe a rota HEAD automaticamente).
  // If-Range (RFC 9110 13.1.5): com Range + If-Range, o Range só vale se o validador casar,
  // por comparação forte, com o ETag atual. ETag fraco (W/) ou data HTTP nunca casam (não
  // emitimos Last-Modified); sem casar, o Range é ignorado e vai o corpo inteiro (200).
  // If-Range sem Range é ignorado. Evita emendar bytes de versões diferentes do áudio.
  app.get(
    "/api/episodes/:id/audio",
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const notFound = () => reply.code(404).send({ error: "not_found" });
      const id = idSchema.safeParse((req.params as { id: string }).id);
      if (!id.success) return notFound();

      const [ep] = await db
        .select()
        .from(episodes)
        .where(eq(episodes.id, id.data));
      // rascunhos são reproduzíveis (o painel ouve antes de publicar)
      if (
        !ep ||
        !ep.audioPath ||
        ep.state === "uploading" ||
        ep.state === "processing"
      ) {
        return notFound();
      }

      const root = resolve(app.config.mediaDir);
      const file = resolve(root, ep.audioPath);
      const rel = relative(root, file);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) return notFound();

      let size: number;
      try {
        const st = await stat(file);
        if (!st.isFile()) return notFound();
        size = st.size;
      } catch {
        return notFound();
      }

      const etag = `"${ep.audioVersion}"`;
      reply
        .header("Accept-Ranges", "bytes")
        .header("ETag", etag)
        .header("Cache-Control", "private, max-age=0, must-revalidate")
        .header("Content-Type", ep.mime || "application/octet-stream");

      if (etagMatches(req.headers["if-none-match"], etag))
        return reply.code(304).send();

      const ifRange = req.headers["if-range"];
      const rangeHeader =
        req.headers.range !== undefined &&
        ifRange !== undefined &&
        (typeof ifRange !== "string" || ifRange.trim() !== etag)
          ? undefined
          : req.headers.range;
      const range = parseRange(rangeHeader, size);
      if (range.kind === "invalid") {
        return reply
          .code(416)
          .header("Content-Range", `bytes */${size}`)
          .send();
      }

      let start = 0;
      let end = size - 1;
      if (range.kind === "range") {
        ({ start, end } = range);
        reply
          .code(206)
          .header("Content-Range", `bytes ${start}-${end}/${size}`);
      }
      const length = size === 0 ? 0 : end - start + 1;
      reply.header("Content-Length", length);

      // HEAD / arquivo vazio: um stream vazio preserva o Content-Length (send() sem corpo o zera)
      if (req.method === "HEAD" || length === 0)
        return reply.send(Readable.from([]));

      const stream = createReadStream(file, { start, end });
      // erro de leitura (arquivo sumiu no meio) ou cliente que desistiu: sem exceção solta
      stream.on("error", () => stream.destroy());
      reply.raw.once("close", () => stream.destroy());
      return reply.send(stream);
    },
  );
}

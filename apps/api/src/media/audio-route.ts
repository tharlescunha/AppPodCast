import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { episodes } from "../db/schema.js";
import { serveFile } from "./serve.js";

// o parser de Range mora em serve.ts (compartilhado com o feed); reexportado por compatibilidade
export { parseRange } from "./serve.js";

const idSchema = z.string().uuid();

export async function audioRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;

  // GET também atende HEAD (Fastify expõe a rota HEAD automaticamente).
  // Range/ETag/If-Range/304/416: ver serveFile (compartilhado com o feed RSS).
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

      return serveFile(req, reply, {
        mediaDir: app.config.mediaDir,
        relPath: ep.audioPath,
        etag: `"${ep.audioVersion}"`,
        contentType: ep.mime || "application/octet-stream",
        notFound,
      });
    },
  );
}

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

      // em conversão/troca de áudio o episódio EXISTE e volta sozinho: 409 (nunca 404, que o app do
      // celular leria como "apagado" e removeria o download offline)
      const busy = () =>
        reply
          .code(409)
          .header("Retry-After", "30")
          .send({
            error: "episode_busy",
            message: "O episódio está em conversão ou em envio. Tente de novo em instantes.",
          });
      const isBusy = (state: string) => state === "processing" || state === "uploading";
      const load = async () => {
        const [row] = await db.select().from(episodes).where(eq(episodes.id, id.data));
        return row;
      };

      const ep = await load();
      if (!ep) return notFound();
      if (isBusy(ep.state)) return busy();
      // rascunhos são reproduzíveis (o painel ouve antes de publicar)
      if (!ep.audioPath) return notFound();

      return serveFile(req, reply, {
        mediaDir: app.config.mediaDir,
        relPath: ep.audioPath,
        etag: `"${ep.audioVersion}"`,
        contentType: ep.mime || "application/octet-stream",
        // arquivo ausente: a troca de áudio pode ter confirmado entre a leitura e o open; relê a linha
        // (a linha já aponta para o arquivo novo) antes de desistir
        onMissing: async () => {
          await new Promise((r) => setTimeout(r, 50));
          const fresh = await load();
          if (!fresh || !fresh.audioPath || isBusy(fresh.state)) return null;
          return {
            relPath: fresh.audioPath,
            etag: `"${fresh.audioVersion}"`,
            contentType: fresh.mime || "application/octet-stream",
          };
        },
        notFound: async () => {
          const fresh = await load().catch(() => undefined);
          return fresh && isBusy(fresh.state) ? busy() : notFound();
        },
      });
    },
  );
}

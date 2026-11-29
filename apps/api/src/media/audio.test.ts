import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createTestApp, insertEpisode } from "../test/helpers.js";
import { episodes } from "../db/schema.js";

type T = Awaited<ReturnType<typeof createTestApp>>;

const SIZE = 1000;
// padrão determinístico: byte i = i % 251
const DATA = Buffer.from(Array.from({ length: SIZE }, (_, i) => i % 251));

let t: T;
let cookie: string;
let id: string;

const db = () => t.app.db;
const get = (
  url: string,
  headers: Record<string, string> = {},
  method: "GET" | "HEAD" = "GET",
) => t.app.inject({ method, url, headers: { cookie, ...headers } });

/** Episódio com arquivo de áudio real (bytes padronizados) em mediaDir/audio. */
async function makeEpisode(o: Partial<typeof episodes.$inferInsert> = {}) {
  const e = await insertEpisode(
    db(),
    { mime: "audio/mpeg", sizeBytes: SIZE, audioVersion: "abc123def456", ...o },
    { mediaDir: t.app.config.mediaDir, withAudio: true },
  );
  await writeFile(join(t.app.config.mediaDir, e.audioPath!), DATA);
  return e;
}

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.app.close();
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
  id = (await makeEpisode()).id;
});

describe("GET /api/episodes/:id/audio", () => {
  it("exige autenticação", async () => {
    const res = await t.app.inject({
      method: "GET",
      url: `/api/episodes/${id}/audio`,
    });
    expect(res.statusCode).toBe(401);
  });

  it("200 completo com cabeçalhos", async () => {
    const res = await get(`/api/episodes/${id}/audio`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(DATA)).toBe(true);
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-length"]).toBe(String(SIZE));
    expect(res.headers["content-type"]).toBe("audio/mpeg");
    expect(res.headers.etag).toBe('"abc123def456"');
    expect(res.headers["cache-control"]).toBe(
      "private, max-age=0, must-revalidate",
    );
  });

  it("bytes=0-99 -> 206 com 100 bytes", async () => {
    const res = await get(`/api/episodes/${id}/audio`, { range: "bytes=0-99" });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 0-99/${SIZE}`);
    expect(res.headers["content-length"]).toBe("100");
    expect(res.rawPayload.equals(DATA.subarray(0, 100))).toBe(true);
  });

  it("bytes=100- devolve o resto", async () => {
    const res = await get(`/api/episodes/${id}/audio`, { range: "bytes=100-" });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 100-${SIZE - 1}/${SIZE}`);
    expect(res.rawPayload.equals(DATA.subarray(100))).toBe(true);
  });

  it("suffix bytes=-50 devolve os últimos 50", async () => {
    const res = await get(`/api/episodes/${id}/audio`, { range: "bytes=-50" });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(
      `bytes ${SIZE - 50}-${SIZE - 1}/${SIZE}`,
    );
    expect(res.rawPayload.equals(DATA.subarray(SIZE - 50))).toBe(true);
  });

  it("suffix maior que o arquivo devolve tudo em 206", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {
      range: "bytes=-5000",
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 0-${SIZE - 1}/${SIZE}`);
    expect(res.rawPayload.equals(DATA)).toBe(true);
  });

  it("fim além do tamanho é limitado a size-1", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {
      range: "bytes=990-99999",
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 990-${SIZE - 1}/${SIZE}`);
    expect(res.rawPayload.equals(DATA.subarray(990))).toBe(true);
  });

  it("um único byte (bytes=5-5)", async () => {
    const res = await get(`/api/episodes/${id}/audio`, { range: "bytes=5-5" });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-length"]).toBe("1");
    expect(res.rawPayload.equals(DATA.subarray(5, 6))).toBe(true);
  });

  it.each([
    "bytes=999999999-",
    `bytes=${SIZE}-`,
    "bytes=-0",
    "bytes=50-10",
    "bytes=abc",
    "bytes=",
    "bytes=-",
    "items=0-5",
    "bytes=1-2-3",
  ])("Range inválido ou insatisfazível %s -> 416", async (range) => {
    const res = await get(`/api/episodes/${id}/audio`, { range });
    expect(res.statusCode).toBe(416);
    expect(res.headers["content-range"]).toBe(`bytes */${SIZE}`);
  });

  it("multi-range é ignorado: responde 200 completo", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {
      range: "bytes=0-1,5-6",
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(DATA)).toBe(true);
  });

  it("If-None-Match igual -> 304 sem corpo", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {
      "if-none-match": '"abc123def456"',
    });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
    expect(res.headers.etag).toBe('"abc123def456"');
  });

  it("If-None-Match diferente -> 200", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {
      "if-none-match": '"outro"',
    });
    expect(res.statusCode).toBe(200);
  });

  it("HEAD devolve cabeçalhos e nenhum corpo", async () => {
    const res = await get(`/api/episodes/${id}/audio`, {}, "HEAD");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-length"]).toBe(String(SIZE));
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.rawPayload.length).toBe(0);
  });

  it("rascunho é reproduzível", async () => {
    const e = await makeEpisode({ state: "draft" });
    const res = await get(`/api/episodes/${e.id}/audio`, {
      range: "bytes=0-9",
    });
    expect(res.statusCode).toBe(206);
  });

  it("404 para id inexistente, não-uuid e arquivo ausente", async () => {
    expect((await get(`/api/episodes/${randomUUID()}/audio`)).statusCode).toBe(
      404,
    );
    const bad = await get("/api/episodes/nao-e-uuid/audio");
    expect(bad.statusCode).toBe(404);
    expect(bad.json()).toEqual({ error: "not_found" });
    const noFile = await makeEpisode();
    await rm(join(t.app.config.mediaDir, noFile.audioPath!));
    const res = await get(`/api/episodes/${noFile.id}/audio`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
  });

  // Mudança deliberada: antes uploading/processing davam 404, que o app do celular lê como "apagado"
  // (remove o download offline). Agora o episódio existe e volta sozinho: 409 episode_busy + Retry-After.
  it("uploading/processing -> 409 episode_busy com Retry-After (nunca 404); HEAD também", async () => {
    for (const state of ["uploading", "processing"] as const) {
      const e = await makeEpisode({ state });
      for (const method of ["GET", "HEAD"] as const) {
        const res = await get(`/api/episodes/${e.id}/audio`, {}, method);
        expect(res.statusCode).toBe(409);
        expect(res.headers["retry-after"]).toBe("30");
        if (method === "GET") expect(res.json().error).toBe("episode_busy");
      }
    }
  });

  it("arquivo ausente com a linha em conversão -> 409; rascunho sem arquivo continua 404", async () => {
    const proc = await makeEpisode({ state: "processing" });
    await rm(join(t.app.config.mediaDir, proc.audioPath!));
    expect((await get(`/api/episodes/${proc.id}/audio`)).statusCode).toBe(409);
    const draft = await makeEpisode({ state: "draft" });
    await rm(join(t.app.config.mediaDir, draft.audioPath!));
    expect((await get(`/api/episodes/${draft.id}/audio`)).statusCode).toBe(404);
  });

  it("ENOENT na primeira abertura e a linha já aponta para o arquivo novo: relê e serve (janela da troca)", async () => {
    const e = await makeEpisode();
    const oldPath = join(t.app.config.mediaDir, e.audioPath!);
    const newRel = `audio/${e.id}.m4a`;
    const NEW = Buffer.from("bytes-do-arquivo-novo");
    await writeFile(join(t.app.config.mediaDir, newRel), NEW);
    // o arquivo antigo some e a linha troca de caminho logo depois da primeira leitura
    await rm(oldPath);
    setTimeout(() => {
      void db()
        .update(episodes)
        .set({ audioPath: newRel, mime: "audio/mp4", audioVersion: "novaversao12" })
        .where(eq(episodes.id, e.id))
        .then(() => undefined);
    }, 10);
    const res = await get(`/api/episodes/${e.id}/audio`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload).toEqual(NEW);
    expect(res.headers.etag).toBe('"novaversao12"');
    expect(res.headers["content-type"]).toBe("audio/mp4");
  });

  it("404 sem audioPath", async () => {
    const e = await insertEpisode(db(), { state: "draft" });
    expect((await get(`/api/episodes/${e.id}/audio`)).statusCode).toBe(404);
  });

  it("audioPath fora de mediaDir -> 404", async () => {
    await db()
      .update(episodes)
      .set({ audioPath: "../../etc/passwd" })
      .where(eq(episodes.id, id));
    expect((await get(`/api/episodes/${id}/audio`)).statusCode).toBe(404);
  });

  describe("If-Range", () => {
    const url = () => `/api/episodes/${id}/audio`;

    it("ETag igual + Range -> 206", async () => {
      const res = await get(url(), {
        range: "bytes=0-99",
        "if-range": '"abc123def456"',
      });
      expect(res.statusCode).toBe(206);
      expect(res.headers["content-range"]).toBe(`bytes 0-99/${SIZE}`);
      expect(res.rawPayload.equals(DATA.subarray(0, 100))).toBe(true);
    });

    it.each([
      ["ETag obsoleto", '"antigo"'],
      ["ETag fraco", 'W/"abc123def456"'],
      ["data HTTP", "Wed, 21 Oct 2015 07:28:00 GMT"],
    ])("%s + Range -> 200 completo com ETag atual", async (_n, ifRange) => {
      const res = await get(url(), {
        range: "bytes=0-99",
        "if-range": ifRange,
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-range"]).toBeUndefined();
      expect(res.headers.etag).toBe('"abc123def456"');
      expect(res.rawPayload.equals(DATA)).toBe(true);
    });

    it("If-Range sem Range -> 200 completo", async () => {
      const res = await get(url(), { "if-range": '"abc123def456"' });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(DATA)).toBe(true);
    });
  });

  it("depois do DELETE do episódio responde 404", async () => {
    expect((await get(`/api/episodes/${id}/audio`)).statusCode).toBe(200);
    const del = await t.app.inject({
      method: "DELETE",
      url: `/api/episodes/${id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    const res = await get(`/api/episodes/${id}/audio`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
  });
});

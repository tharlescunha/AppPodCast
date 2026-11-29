import { TTS_MAX_CHARS, ttsRequestSchema, type TtsStatusDTO } from '@appodcast/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { episodes, topics, ttsJobs } from '../db/schema.js';
import { toEpisodeDTO } from '../episodes/dto.js';
import { requireJsonObject } from '../feed/routes.js';
import { chunkText } from './chunker.js';
import { createTtsClient, type TtsClient } from './client.js';
import { createTtsEpisode } from './jobs.js';
import { toSpokenText } from './plain.js';

export const TTS_ENABLE_HINT = 'docker compose --profile tts up -d --build';
const UNAVAILABLE_MESSAGE =
  'O serviço de voz não está no ar. Para habilitar, rode no servidor: ' +
  `${TTS_ENABLE_HINT} (na primeira vez ele monta a imagem de cerca de 0,7 GB). ` +
  'Depois de iniciar, recarregue esta página.';

/** Tamanho dos blocos enviados ao serviço (o Piper aceita até 4000; 1000 mantém a pausa e o progresso). */
export const TTS_CHUNK_CHARS = 1000;

export async function ttsRoutes(app: FastifyInstance, opts: { client?: TtsClient } = {}): Promise<void> {
  const { db, config } = app;
  const client = opts.client ?? createTtsClient({ url: config.ttsUrl, timeoutMs: config.ttsTimeoutMs });
  const auth = { preHandler: app.requireAuth };
  const authJson = { preHandler: [app.requireAuth, requireJsonObject] };

  app.get('/api/tts/status', auth, async (_req, reply): Promise<TtsStatusDTO> => {
    reply.header('Cache-Control', 'no-store');
    const limits = { maxChars: TTS_MAX_CHARS };
    // nunca é erro: serviço fora do ar = available:false
    const st = await client.status();
    if (st.available && st.voices?.length) return { available: true, voices: st.voices, limits };
    return { available: false, limits, hint: `Para habilitar: ${TTS_ENABLE_HINT}` };
  });

  app.post('/api/tts', authJson, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = ttsRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const { title, text, topicId } = parsed.data;

    // serviço fora do ar: nada é criado
    const st = await client.status();
    if (!st.available || !st.voices?.length) {
      return reply.code(503).send({ error: 'tts_indisponivel', message: UNAVAILABLE_MESSAGE });
    }
    const voice = parsed.data.voice ?? st.voices[0]!.id;
    if (!st.voices.some((v) => v.id === voice)) {
      return reply.code(422).send({
        error: 'validation_error',
        details: { formErrors: [], fieldErrors: { voice: ['Voz não encontrada'] } },
      });
    }
    if (topicId) {
      const [t] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, topicId));
      if (!t) {
        return reply.code(422).send({
          error: 'validation_error',
          details: { formErrors: [], fieldErrors: { topicId: ['Tema não encontrado'] } },
        });
      }
    }
    const totalChunks = chunkText(toSpokenText(text), { maxChars: TTS_CHUNK_CHARS }).length;
    if (totalChunks === 0) {
      return reply.code(422).send({
        error: 'validation_error',
        details: { formErrors: [], fieldErrors: { text: ['O texto não tem nada para ser falado.'] } },
      });
    }

    const id = await createTtsEpisode(db, { title, text, voice, topicId: topicId ?? null, totalChunks });
    const [row] = await db.select().from(episodes).where(eq(episodes.id, id));
    const [job] = await db.select().from(ttsJobs).where(eq(ttsJobs.episodeId, id));
    // só ids e contagens vão para o log (nunca título ou texto)
    req.log.info({ episodeId: id, chunks: totalChunks }, 'tts: episódio criado');
    return reply.code(201).send(toEpisodeDTO(row!, null, null, job ?? null));
  });
}

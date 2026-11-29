import { z } from 'zod';

export const PART_SIZE = 20971520;
export const MAX_UPLOAD_BYTES = 2147483648;
export const COMPLETE_RATIO = 0.95;

// Conta pontos de código (emoji = 1 caractere), não unidades UTF-16.
// Postgres não aceita NUL (\u0000) em text; rejeitamos na validação (422) em vez de dar 500.
const noNul = (v: string) => !v.includes('\u0000');
const NUL_MSG = { message: 'Caractere inválido' };
const text = () => z.string().refine(noNul, NUL_MSG);
const maxChars = (n: number) =>
  text().refine((v) => [...v].length <= n, { message: `Máximo de ${n} caracteres` });

export const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const topicInputSchema = z.object({
  name: text().pipe(z.string().min(1).max(100)),
  description: text().pipe(z.string().max(2000)).optional(),
});

export const episodeUpdateSchema = z
  .object({
    title: maxChars(200).refine((v) => v.length >= 1, { message: 'Obrigatório' }).optional(),
    description: text().pipe(z.string().max(5000)).optional(),
    notes: text().pipe(z.string().max(100000)).optional(),
    topicId: z.string().uuid().nullable().optional(),
    state: z.enum(['draft', 'published']).optional(),
    /** "Ouvir depois": aceito sozinho em qualquer estado do episódio. */
    favorite: z.boolean().optional(),
  })
  .strict();

export const progressInputSchema = z.object({
  positionSeconds: z.number().min(0),
  clientUpdatedAt: z.number().int(),
});

export const uploadInitSchema = z.object({
  filename: text().pipe(z.string().min(1)),
  size: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
});

/** Conclusão do upload; com `replaceEpisodeId` troca o áudio de um episódio existente. */
export const uploadCompleteSchema = z.object({
  title: text()
    .refine((v) => v.trim().length > 0 && [...v].length <= 200)
    .optional(),
  replaceEpisodeId: z.string().uuid().optional(),
  resetProgress: z.boolean().optional(),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type TopicInput = z.infer<typeof topicInputSchema>;
export type EpisodeUpdateInput = z.infer<typeof episodeUpdateSchema>;
export type ProgressInput = z.infer<typeof progressInputSchema>;
export type UploadInitInput = z.infer<typeof uploadInitSchema>;
export type UploadCompleteInput = z.infer<typeof uploadCompleteSchema>;

export const feedSettingsInputSchema = z.object({ enabled: z.boolean() }).strict();

import { z } from 'zod';

export const PART_SIZE = 20971520;
export const MAX_UPLOAD_BYTES = 2147483648;
export const COMPLETE_RATIO = 0.95;

// Conta pontos de código (emoji = 1 caractere), não unidades UTF-16.
const maxChars = (n: number) =>
  z.string().refine((v) => [...v].length <= n, { message: `Máximo de ${n} caracteres` });

export const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const topicInputSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(2000).optional(),
});

export const episodeUpdateSchema = z.object({
  title: maxChars(200).refine((v) => v.length >= 1, { message: 'Obrigatório' }).optional(),
  description: z.string().max(5000).optional(),
  notes: z.string().max(100000).optional(),
  topicId: z.string().uuid().nullable().optional(),
  state: z.enum(['draft', 'published']).optional(),
});

export const progressInputSchema = z.object({
  positionSeconds: z.number().min(0),
  clientUpdatedAt: z.number().int(),
});

export const uploadInitSchema = z.object({
  filename: z.string().min(1),
  size: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type TopicInput = z.infer<typeof topicInputSchema>;
export type EpisodeUpdateInput = z.infer<typeof episodeUpdateSchema>;
export type ProgressInput = z.infer<typeof progressInputSchema>;
export type UploadInitInput = z.infer<typeof uploadInitSchema>;

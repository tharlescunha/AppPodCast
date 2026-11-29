import { z } from 'zod';

/** Limite de caracteres do texto de um episódio gerado por voz (após normalizar). */
export const TTS_MAX_CHARS = 60000;
/** Estimativa de fala: caracteres por minuto (≈ 150 palavras por minuto em português). */
export const TTS_CHARS_PER_MINUTE = 900;

/** Quebras de linha do Windows/Mac antigo viram \n; sem espaços nas pontas. */
export function normalizeScriptText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim();
}

/** Tamanho do texto em pontos de código (emoji = 1), já normalizado. */
export function scriptLength(raw: string): number {
  return [...normalizeScriptText(raw)].length;
}

/** Minutos estimados de áudio (arredondados para cima; 0 para texto vazio). */
export function estimateSpokenMinutes(chars: number): number {
  return chars <= 0 ? 0 : Math.max(1, Math.ceil(chars / TTS_CHARS_PER_MINUTE));
}

const noNul = (v: string) => !v.includes('\u0000');

export const ttsRequestSchema = z
  .object({
    title: z
      .string()
      .refine(noNul, { message: 'Caractere inválido' })
      .refine((v) => [...v].length >= 1, { message: 'Obrigatório' })
      .refine((v) => [...v].length <= 200, { message: 'Máximo de 200 caracteres' }),
    text: z
      .string()
      .refine(noNul, { message: 'Caractere inválido' })
      .transform(normalizeScriptText)
      .refine((v) => v.length > 0, { message: 'Obrigatório' })
      .refine((v) => [...v].length <= TTS_MAX_CHARS, {
        message: `O texto passa do limite de ${TTS_MAX_CHARS.toLocaleString('pt-BR')} caracteres.`,
      }),
    topicId: z.string().uuid().nullable().optional(),
    voice: z.string().min(1).max(100).optional(),
  })
  .strict();

export type TtsRequestInput = z.infer<typeof ttsRequestSchema>;

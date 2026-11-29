import { z } from 'zod';

/** Limites do lote de escuta (cliente e servidor usam os mesmos números). */
export const LISTEN_MAX_ENTRIES = 100;
export const LISTEN_MAX_SECONDS_PER_ENTRY = 86_400;
/** Escuta de até 2 dias no futuro é aceita (fusos à frente do servidor); mais velha que 400 dias, não. */
export const LISTEN_MAX_FUTURE_DAYS = 2;
export const LISTEN_MAX_PAST_DAYS = 400;
/** Dia só conta para a sequência com pelo menos isto de escuta. */
export const LISTEN_STREAK_MIN_SECONDS = 60;
export const LISTEN_DEFAULT_TZ = 'America/Sao_Paulo';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` que existe de verdade no calendário (rejeita 2026-02-30). */
export function isValidDay(day: string): boolean {
  if (!DAY_RE.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  if (y < 1970) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Soma `n` dias a um dia `YYYY-MM-DD` (calendário puro, sem fuso nem horário de verão). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Diferença em dias inteiros `a - b` entre dois dias `YYYY-MM-DD`. */
export function diffDays(a: string, b: string): number {
  const ms = (s: string) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(a) - ms(b)) / 86_400_000);
}

export const listeningEntrySchema = z
  .object({
    day: z.string().refine(isValidDay, { message: 'Dia inválido' }),
    topicId: z.string().uuid().nullable(),
    seconds: z.number().int().min(1).max(LISTEN_MAX_SECONDS_PER_ENTRY),
  })
  .strict();

export const listeningBatchSchema = z
  .object({
    batchId: z.string().uuid(),
    entries: z.array(listeningEntrySchema).min(1).max(LISTEN_MAX_ENTRIES),
  })
  .strict();

export type ListeningEntry = z.infer<typeof listeningEntrySchema>;
export type ListeningBatch = z.infer<typeof listeningBatchSchema>;

export interface ListeningDayDTO {
  day: string;
  seconds: number;
}

export interface ListeningTopicDTO {
  topicId: string | null;
  name: string;
  seconds: number;
}

/** `GET /api/stats/listening`: tempo de ÁUDIO ouvido (velocidade maior conta mais). */
export interface ListeningStatsDTO {
  days: ListeningDayDTO[];
  topics: ListeningTopicDTO[];
  totalSeconds: number;
  streakDays: number;
}

import {
  LISTEN_MAX_FUTURE_DAYS,
  LISTEN_MAX_PAST_DAYS,
  LISTEN_STREAK_MIN_SECONDS,
  addDays,
  diffDays,
  type ListeningDayDTO,
} from '@appodcast/shared';

/** Fuso IANA válido? (Intl recusa nomes desconhecidos.) */
export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Dia local `YYYY-MM-DD` de um instante num fuso IANA. */
export function localDay(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** O dia enviado pelo aparelho cabe na janela aceita? (referência: o dia UTC do servidor.) */
export function dayInAcceptedWindow(day: string, now: Date): boolean {
  const today = now.toISOString().slice(0, 10);
  const delta = diffDays(day, today);
  return delta <= LISTEN_MAX_FUTURE_DAYS && delta >= -LISTEN_MAX_PAST_DAYS;
}

/** Série ascendente de `days` dias terminando em `today`, zerando os dias sem escuta. */
export function fillDays(
  secondsPerDay: ReadonlyMap<string, number>,
  today: string,
  days: number,
): ListeningDayDTO[] {
  const out: ListeningDayDTO[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    out.push({ day, seconds: secondsPerDay.get(day) ?? 0 });
  }
  return out;
}

/**
 * Dias seguidos com pelo menos um minuto de escuta, terminando hoje; se hoje ainda não chegou
 * ao mínimo, a contagem termina ontem (a sequência só quebra quando um dia INTEIRO passa em branco).
 */
export function computeStreak(secondsPerDay: ReadonlyMap<string, number>, today: string): number {
  const ok = (d: string) => (secondsPerDay.get(d) ?? 0) >= LISTEN_STREAK_MIN_SECONDS;
  let cursor = ok(today) ? today : addDays(today, -1);
  let n = 0;
  while (ok(cursor)) {
    n++;
    cursor = addDays(cursor, -1);
  }
  return n;
}

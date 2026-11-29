/** Dia local do aparelho (`YYYY-MM-DD`): é o dia que o servidor grava, sem recalcular por fuso. */
export function localDayOf(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Fuso IANA do aparelho (usado pelo servidor só para saber qual é "hoje"). */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function valid(n: number | null): n is number {
  return n !== null && Number.isFinite(n) && n >= 0;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${Math.round(v)} B` : `${nf1.format(v)} ${units[i]}`;
}

/** Duração em texto curto para listas: "59 s", "12 min", "1 h 05 min". */
export function formatDuration(seconds: number | null): string {
  if (!valid(seconds)) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const total = Math.round(s / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')} min`;
}

/** Relógio do player: "0:59", "12:03", "1:05:00". */
export function formatClock(seconds: number | null): string {
  if (!valid(seconds)) return '—';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Percentual inteiro (0..100) de position sobre duration; 0 se a duração é desconhecida. */
export function progressPercent(position: number, duration: number | null): number {
  if (!duration || duration <= 0 || !Number.isFinite(position)) return 0;
  return Math.min(100, Math.max(0, Math.round((position / duration) * 100)));
}

/** "há 5 min", "há 3 h", "há 2 dias" (hora de parede; só para exibir). */
export function formatAgo(at: number, now: number): string {
  if (!Number.isFinite(at)) return '—';
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'há 1 dia' : `há ${d} dias`;
}

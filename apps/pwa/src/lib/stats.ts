import type { ListeningDayDTO, ListeningTopicDTO } from '@appodcast/shared';

/**
 * "Tempo ouvido" é tempo de ÁUDIO: ouvir 10 min a 1,5x conta 15 min.
 * Formato curto pt-BR: "42 s", "45 min", "2 h", "2 h 15 min".
 */
export function formatListened(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (s < 60) return `${s} s`;
  const total = Math.round(s / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Soma de uma fatia da série diária. */
export function sumSeconds(days: ListeningDayDTO[]): number {
  return days.reduce((a, d) => a + d.seconds, 0);
}

export interface WeekSummary {
  thisWeek: number;
  prevWeek: number;
}

/** Últimos 7 dias contra os 7 anteriores (precisa de uma série ascendente de pelo menos 14 dias). */
export function weekSummary(days: ListeningDayDTO[]): WeekSummary {
  const last = days.slice(-7);
  const prev = days.slice(-14, -7);
  return { thisWeek: sumSeconds(last), prevWeek: sumSeconds(prev) };
}

/** "+1 h 20 min em relação à semana passada"; diferenças menores que 1 min contam como igual. */
export function weekComparisonText({ thisWeek, prevWeek }: WeekSummary): string {
  if (thisWeek === 0 && prevWeek === 0) return '';
  if (prevWeek === 0) return 'Semana passada sem escuta registrada.';
  const diff = thisWeek - prevWeek;
  if (Math.abs(diff) < 60) return 'Igual à semana passada.';
  const sign = diff > 0 ? '+' : '−';
  return `${sign}${formatListened(Math.abs(diff))} em relação à semana passada`;
}

export function streakText(days: number): string {
  return `Sequência: ${days} ${days === 1 ? 'dia' : 'dias'}`;
}

/** Rótulo curto e acessível de um dia `YYYY-MM-DD`: "sex., 29/11". */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
}

/** Inicial do dia da semana, para o eixo do gráfico de 7 dias ("S", "T"...). */
export function weekdayInitial(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'narrow' }).toUpperCase();
}

export interface ChartBar {
  day: string;
  seconds: number;
  /** 0..1 da altura (o dia mais ouvido ocupa 1; dia com escuta nunca fica abaixo de 0,04 para ser visível). */
  ratio: number;
  /** Texto do eixo: inicial do dia da semana (7 dias) ou dia do mês de 5 em 5 (30 dias, demais vazios). */
  axis: string;
  /** "sex., 29/11: 1 h 20 min": serve ao title e à tabela oculta. */
  text: string;
}

export interface ChartData {
  bars: ChartBar[];
  maxSeconds: number;
  /** Descrição curta para o `aria-label` do gráfico. */
  summary: string;
}

/** Monta as barras dos últimos `range` dias (a série vem ascendente e já zerada pelo servidor). */
export function buildChart(days: ListeningDayDTO[], range: 7 | 30): ChartData {
  const slice = days.slice(-range);
  const max = Math.max(0, ...slice.map((d) => d.seconds));
  const bars = slice.map((d, i): ChartBar => {
    const dayOfMonth = d.day.slice(8);
    const axis = range === 7 ? weekdayInitial(d.day) : i % 5 === slice.length % 5 || i === slice.length - 1 ? String(Number(dayOfMonth)) : '';
    return {
      day: d.day,
      seconds: d.seconds,
      ratio: max === 0 || d.seconds === 0 ? 0 : Math.max(0.04, d.seconds / max),
      axis,
      text: `${dayLabel(d.day)}: ${formatListened(d.seconds)}`,
    };
  });
  const total = sumSeconds(slice);
  return {
    bars,
    maxSeconds: max,
    summary: `Gráfico de barras do tempo ouvido nos últimos ${range} dias. Total: ${formatListened(total)}.`,
  };
}

export interface TopicBar {
  key: string;
  name: string;
  seconds: number;
  ratio: number;
}

/** Até `n` temas mais ouvidos com a razão da barra (o primeiro ocupa 1). */
export function topTopics(topics: ListeningTopicDTO[], n = 5): TopicBar[] {
  const sorted = [...topics].filter((t) => t.seconds > 0).sort((a, b) => b.seconds - a.seconds).slice(0, n);
  const max = sorted[0]?.seconds ?? 0;
  return sorted.map((t) => ({
    key: t.topicId ?? 'none',
    name: t.name,
    seconds: t.seconds,
    ratio: max === 0 ? 0 : Math.max(0.04, t.seconds / max),
  }));
}

export function isEmptyStats(totalSeconds: number, streakDays: number, topics: ListeningTopicDTO[]): boolean {
  return totalSeconds === 0 && streakDays === 0 && topics.length === 0;
}

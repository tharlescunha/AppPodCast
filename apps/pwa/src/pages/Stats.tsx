import { useEffect, useState } from 'react';
import type { ListeningStatsDTO } from '@appodcast/shared';
import { getListening } from '../api';
import { RefreshButton } from '../components/RefreshButton';
import { TopBar } from '../components/TopBar';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { useLoad } from '../hooks';
import {
  buildChart,
  formatListened,
  isEmptyStats,
  streakText,
  topTopics,
  weekComparisonText,
  weekSummary,
} from '../lib/stats';
import { statsOutbox } from '../stats/instance';

type Range = 7 | 30;

interface StatsData {
  /** 14 dias: total da semana e comparação com a anterior. */
  week: ListeningStatsDTO;
  /** Janela escolhida: gráfico e temas. */
  range: ListeningStatsDTO;
}

function loadStats(range: Range): Promise<StatsData> {
  return Promise.all([getListening(14), getListening(range)]).then(([week, r]) => ({ week, range: r }));
}

function Chart({ data, range }: { data: ListeningStatsDTO; range: Range }) {
  const chart = buildChart(data.days, range);
  return (
    <div className="stats-chart-wrap">
      <div className="stats-chart" role="img" aria-label={chart.summary}>
        {chart.bars.map((b) => (
          <div key={b.day} className="stats-col" title={b.text} aria-hidden="true">
            <div className="stats-bar-slot">
              <div className={b.seconds > 0 ? 'stats-bar' : 'stats-bar zero'} style={{ height: `${Math.round(b.ratio * 100)}%` }} />
            </div>
            <span className="stats-axis">{b.axis}</span>
          </div>
        ))}
      </div>
      <table className="sr-only">
        <caption>Tempo ouvido por dia, últimos {range} dias</caption>
        <thead>
          <tr>
            <th scope="col">Dia</th>
            <th scope="col">Tempo ouvido</th>
          </tr>
        </thead>
        <tbody>
          {chart.bars.map((b) => (
            <tr key={b.day}>
              <th scope="row">{b.text.split(':')[0]}</th>
              <td>{formatListened(b.seconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Stats() {
  const [range, setRange] = useState<Range>(7);
  const load = useLoad(() => loadStats(range), [range]);
  const { data, error, loading, reload } = load;

  // um envio aceito pelo servidor (o que acabou de ser ouvido) atualiza os números na tela
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = statsOutbox.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(reload, 400);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [reload]);

  const summary = data ? weekSummary(data.week.days) : null;
  const comparison = summary ? weekComparisonText(summary) : '';
  const topics = data ? topTopics(data.range.topics) : [];
  const empty = data ? isEmptyStats(data.week.totalSeconds + data.range.totalSeconds, data.week.streakDays, data.range.topics) : false;

  return (
    <div className="page">
      <TopBar actions={<RefreshButton load={{ loading, error, reload }} />} />
      <header className="page-head">
        <h1 className="page-title">Sua escuta</h1>
      </header>

      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <RowsSkeleton rows={4} />
      ) : empty ? (
        <EmptyState title="Ainda não há escuta registrada">Ouça um episódio e volte aqui para ver o seu tempo.</EmptyState>
      ) : (
        data &&
        summary && (
          <>
            <section className="stats-hero" aria-labelledby="h-week">
              <h2 className="stats-hero-label" id="h-week">Esta semana</h2>
              <p className="stats-hero-value">{formatListened(summary.thisWeek)}</p>
              {comparison && <p className="muted">{comparison}</p>}
              <p className="stats-streak">{streakText(data.week.streakDays)}</p>
            </section>

            <section aria-labelledby="h-chart">
              <div className="stats-head">
                <h2 className="section-title" id="h-chart">Tempo ouvido</h2>
                <div className="stats-range" role="group" aria-label="Período">
                  {([7, 30] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={range === r ? 'chip active' : 'chip'}
                      aria-pressed={range === r}
                      onClick={() => setRange(r)}
                    >
                      {r} dias
                    </button>
                  ))}
                </div>
              </div>
              <Chart data={data.range} range={range} />
              <p className="muted small">Total nos últimos {range} dias: {formatListened(data.range.totalSeconds)}</p>
            </section>

            <section aria-labelledby="h-topics">
              <h2 className="section-title" id="h-topics">Temas mais ouvidos</h2>
              {topics.length === 0 ? (
                <p className="muted">Nenhum tema neste período.</p>
              ) : (
                <ol className="stats-topics">
                  {topics.map((t) => (
                    <li key={t.key} className="stats-topic">
                      <div className="stats-topic-row">
                        <span className="truncate">{t.name}</span>
                        <span className="muted small">{formatListened(t.seconds)}</span>
                      </div>
                      <div className="stats-topic-track" aria-hidden="true">
                        <div className="stats-topic-fill" style={{ width: `${Math.round(t.ratio * 100)}%` }} />
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <p className="muted small stats-note">
              O tempo conta o áudio ouvido: em velocidade maior que 1x, cada minuto de relógio conta mais. Os dias seguem a
              data do seu aparelho.
            </p>
          </>
        )
      )}
    </div>
  );
}

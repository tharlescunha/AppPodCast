import type { EpisodeDTO } from '@appodcast/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStats, listEpisodes, type Stats } from '../api';
import { CoverImage } from '../components/CoverImage';
import { StatusBadge } from '../components/StatusBadge';
import { formatBytes, formatDuration, formatHours } from '../format';

export function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [recent, setRecent] = useState<EpisodeDTO[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    Promise.all([getStats(), listEpisodes({})])
      .then(([s, eps]) => {
        setStats(s);
        setRecent(eps.slice(0, 6));
      })
      .catch(() => setError(true));
  }, []);

  const cards: [string, string][] = stats
    ? [
        ['Episódios', String(stats.episodes)],
        ['Horas de conteúdo', formatHours(stats.totalSeconds)],
        ['Espaço usado', formatBytes(stats.totalBytes)],
        ['Ouvido', `${stats.heardPercent}%`],
      ]
    : [];

  return (
    <>
      <h1 className="page-title">Painel</h1>
      {error && <p className="form-error">Não foi possível carregar os dados.</p>}
      <div className="stats">
        {stats
          ? cards.map(([label, value]) => (
              <div className="card stat" key={label}>
                <span className="stat-label">{label}</span>
                <span className="stat-value">{value}</span>
              </div>
            ))
          : [0, 1, 2, 3].map((i) => <div className="card stat skeleton" key={i} />)}
      </div>
      <p className="muted small">Estatísticas consideram apenas episódios publicados.</p>
      <h2 className="section-title">Episódios recentes</h2>
      {recent === null ? (
        <p className="muted">Carregando…</p>
      ) : recent.length === 0 ? (
        <p className="empty">Nenhum episódio ainda. <Link to="/upload">Envie o primeiro.</Link></p>
      ) : (
        <ul className="card list">
          {recent.map((e) => (
            <li key={e.id} className="list-row">
              <CoverImage url={e.coverUrl} name={e.title} size={40} />
              <Link to={`/episodes/${e.id}`} className="list-title truncate">{e.title}</Link>
              <span className="muted small">{formatDuration(e.durationSeconds)}</span>
              <StatusBadge state={e.state} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

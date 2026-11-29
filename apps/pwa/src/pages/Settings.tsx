import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { listTopics, logout } from '../api';
import { clearCachedUsername, logoutOutcome } from '../session';
import { useUser } from '../components/Layout';
import { ChevronIcon } from '../components/Icons';
import { autoDownloadPrefs, LIMIT_CHOICES_GB, useAutoDownloadPrefs } from '../offline/autoDownloadState';
import { cachedTopicNames, cacheTopicNames } from '../offline/topicNames';
import { NO_TOPIC_NAME, NO_TOPIC_SLUG } from '../noTopic';
import { forgetPlayedOnSignOut } from '../player/playerStore';

function AutoDownloadSettings() {
  const prefs = useAutoDownloadPrefs();
  const [names, setNames] = useState<Record<string, string>>(() => cachedTopicNames());
  useEffect(() => {
    listTopics().then(
      (all) => {
        cacheTopicNames(all);
        setNames(Object.fromEntries(all.map((t) => [t.id, t.name])));
      },
      () => undefined,
    );
  }, []);
  const marked = Object.keys(prefs.topics);

  return (
    <section aria-labelledby="h-auto-dl">
      <h2 className="section-title" id="h-auto-dl">
        Downloads automáticos
      </h2>
      <ul className="settings-list">
        <li className="settings-item">
          <label htmlFor="auto-limit" className="settings-label">
            Parar de baixar automaticamente acima de
          </label>
          <select
            id="auto-limit"
            className="select"
            value={prefs.limitGB === null ? 'none' : String(prefs.limitGB)}
            onChange={(e) => autoDownloadPrefs().setLimitGB(e.target.value === 'none' ? null : Number(e.target.value))}
          >
            {LIMIT_CHOICES_GB.map((gb) => (
              <option key={gb ?? 'none'} value={gb === null ? 'none' : String(gb)}>
                {gb === null ? 'Sem limite' : `${gb} GB`}
              </option>
            ))}
          </select>
        </li>
        {marked.length === 0 ? (
          <li className="settings-item">
            <span className="muted small">
              Nenhum tema marcado. Abra um tema e ligue “Manter os novos episódios baixados”.
            </span>
          </li>
        ) : (
          marked.map((key) => (
            <li key={key}>
              <Link
                to={`/tema/${key === 'none' ? NO_TOPIC_SLUG : key}`}
                className="settings-item settings-link"
                aria-label={`Abrir o tema ${key === 'none' ? NO_TOPIC_NAME : (names[key] ?? 'sem nome')}`}
              >
                <span className="truncate">{key === 'none' ? NO_TOPIC_NAME : (names[key] ?? 'Tema')}</span>
                <span className="muted small">Marcado</span>
                <ChevronIcon />
              </Link>
            </li>
          ))
        )}
      </ul>
      <p className="muted small auto-note">
        Só baixa com o app aberto e, quando o aparelho informa, fora dos dados móveis. O iPhone não permite baixar em
        segundo plano. O limite vale para o total já baixado: nada é apagado automaticamente.
      </p>
    </section>
  );
}

export function Settings() {
  const user = useUser();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    setBusy(true);
    setError(null);
    let failure: unknown = null;
    try {
      await logout();
    } catch (e) {
      failure = e;
    }
    const outcome = logoutOutcome(failure);
    if (outcome === 'done') {
      clearCachedUsername();
      forgetPlayedOnSignOut();
      navigate('/login', { replace: true });
      return;
    }
    // sem rede o cookie continua válido: não finge que saiu
    setError(
      outcome === 'offline'
        ? 'Sem conexão: não foi possível sair'
        : 'Não foi possível sair. Tente de novo.',
    );
    setBusy(false);
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Ajustes</h1>
      </header>
      <ul className="settings-list">
        <li className="settings-item">
          <span className="muted">Usuário</span>
          <strong className="truncate">{user || '—'}</strong>
        </li>
        <li>
          <Link to="/escuta" className="settings-item settings-link">
            <span>Sua escuta</span>
            <span className="muted small">Horas e sequência</span>
            <ChevronIcon />
          </Link>
        </li>
        <li>
          {/* Downloads: a Task 16 preenche a tela (episódios offline). */}
          <Link to="/downloads" className="settings-item settings-link">
            <span>Downloads</span>
            <span className="muted small">Gerenciar offline</span>
            <ChevronIcon />
          </Link>
        </li>
        <li className="settings-item">
          <span className="muted">Versão do app</span>
          <strong>{__APP_VERSION__}</strong>
        </li>
      </ul>
      <AutoDownloadSettings />
      <button type="button" className="btn btn-lg btn-danger" onClick={signOut} disabled={busy}>
        {busy ? 'Saindo…' : 'Sair'}
      </button>
      {error && (
        <p className="form-error" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}
    </div>
  );
}

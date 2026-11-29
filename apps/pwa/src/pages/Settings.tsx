import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { logout } from '../api';
import { clearCachedUsername, logoutOutcome } from '../session';
import { useUser } from '../components/Layout';
import { ChevronIcon } from '../components/Icons';
import { forgetPlayedOnSignOut } from '../player/playerStore';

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

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { logout } from '../api';
import { useUser } from '../components/Layout';
import { ChevronIcon } from '../components/Icons';

export function Settings() {
  const user = useUser();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      await logout();
    } finally {
      navigate('/login', { replace: true });
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Ajustes</h1>
      </header>
      <ul className="settings-list">
        <li className="settings-item">
          <span className="muted">Usuário</span>
          <strong className="truncate">{user}</strong>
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
    </div>
  );
}

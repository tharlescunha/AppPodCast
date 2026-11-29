import { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet, useNavigate } from 'react-router-dom';
import { logout, me } from '../api';

export function Layout() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const navigate = useNavigate();
  useEffect(() => {
    me()
      .then((r) => setUser(r.username))
      .catch(() => setUser(null));
  }, []);
  if (user === undefined) return <div className="boot">Carregando…</div>;
  if (user === null) return <Navigate to="/login" replace />;
  const link = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          AppPodCast
        </div>
        <nav aria-label="Principal">
          <NavLink to="/" end className={link}>Painel</NavLink>
          <NavLink to="/episodes" className={link}>Episódios</NavLink>
          <NavLink to="/topics" className={link}>Temas</NavLink>
          <NavLink to="/upload" className={link}>Enviar</NavLink>
          <NavLink to="/criar-do-texto" className={link}>Criar do texto</NavLink>
          <NavLink to="/ajustes" className={link}>Ajustes</NavLink>
        </nav>
        <div className="sidebar-foot">
          <span className="muted truncate">{user}</span>
          <button
            className="btn btn-ghost"
            onClick={() => logout().finally(() => navigate('/login', { replace: true }))}
          >
            Sair
          </button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

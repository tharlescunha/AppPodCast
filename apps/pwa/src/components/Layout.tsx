import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { me } from '../api';
import { usePlayerState } from '../player/playerStore';
import { cacheUsername, cachedUsername, clearCachedUsername, resolveSession, type SessionState } from '../session';
import { BottomNav } from './BottomNav';
import { CoverImage } from './CoverImage';
import { PlayIcon } from './Icons';

const UserContext = createContext<string>('');
/** Nome do usuário (do servidor, ou o último conhecido quando offline). */
export const useUser = () => useContext(UserContext);

const OfflineContext = createContext<{ offline: boolean; retry: () => void }>({
  offline: false,
  retry: () => undefined,
});
export const useOffline = () => useContext(OfflineContext);

/** Placeholder do mini-player: a Task 15 substitui por controles reais. */
function MiniBar() {
  const { current } = usePlayerState();
  if (!current) return null;
  return (
    <div className="mini-bar" role="status" aria-label="Episódio selecionado">
      <CoverImage url={current.coverUrl} name={current.title} size={40} />
      <span className="mini-title truncate">{current.title}</span>
      <span className="mini-play" aria-hidden="true">
        <PlayIcon />
      </span>
    </div>
  );
}

export function Layout() {
  const [session, setSession] = useState<SessionState | undefined>(undefined);
  const { current } = usePlayerState();

  const check = useCallback(() => {
    me().then(
      (r) => resolveSession({ ok: true, username: r.username }),
      (error: unknown) => resolveSession({ ok: false, error }),
    ).then((next) => {
      if (next.kind === 'authenticated') cacheUsername(next.username);
      if (next.kind === 'login') clearCachedUsername();
      setSession(next);
    });
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  // Offline com cookie válido: ao voltar a rede, confirma a sessão de novo.
  useEffect(() => {
    if (session?.kind !== 'offline') return;
    window.addEventListener('online', check);
    return () => window.removeEventListener('online', check);
  }, [session?.kind, check]);

  if (session === undefined) return <div className="boot">Carregando…</div>;
  if (session.kind === 'login') return <Navigate to="/login" replace />;
  const offline = session.kind === 'offline';
  const user = session.kind === 'authenticated' ? session.username : (cachedUsername() ?? '');
  return (
    <UserContext.Provider value={user}>
      <OfflineContext.Provider value={{ offline, retry: check }}>
        <div className={current ? 'app has-mini' : 'app'}>
          {offline && (
            <div className="offline-banner" role="status">
              <span>Sem conexão com o servidor</span>
              <button type="button" className="banner-btn" onClick={check}>
                Tentar de novo
              </button>
            </div>
          )}
          <main className="main">
            <Outlet />
          </main>
          <MiniBar />
          <BottomNav />
        </div>
      </OfflineContext.Provider>
    </UserContext.Provider>
  );
}

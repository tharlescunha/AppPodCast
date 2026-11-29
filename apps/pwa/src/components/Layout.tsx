import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { me } from '../api';
import { pauseAutoDownload, startAutoDownload } from '../offline/autoDownloadApp';
import { startDownloadsSync } from '../offline/downloadsStore';
import { forgetPlayedOnSignOut, restoreLastPlayed, usePlayerState } from '../player/playerStore';
import { startProgressSync } from '../sync/instance';
import { startStatsSync } from '../stats/instance';
import { cacheUsername, cachedUsername, clearCachedUsername, resolveSession, type SessionState } from '../session';
import { BottomNav } from './BottomNav';
import { FavoriteNotice } from './FavoriteButton';
import { MiniPlayer } from './MiniPlayer';

const UserContext = createContext<string>('');
/** Nome do usuário (do servidor, ou o último conhecido quando offline). */
export const useUser = () => useContext(UserContext);

const OfflineContext = createContext<{ offline: boolean; retry: () => void }>({
  offline: false,
  retry: () => undefined,
});
export const useOffline = () => useContext(OfflineContext);

export function Layout() {
  const [session, setSession] = useState<SessionState | undefined>(undefined);
  const { current } = usePlayerState();
  const fullPlayer = useLocation().pathname === '/player';

  const check = useCallback(() => {
    me().then(
      (r) => resolveSession({ ok: true, username: r.username }),
      (error: unknown) => resolveSession({ ok: false, error }),
    ).then((next) => {
      if (next.kind === 'authenticated') cacheUsername(next.username);
      if (next.kind === 'login') {
        clearCachedUsername();
        forgetPlayedOnSignOut();
      }
      setSession(next);
    });
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  // Sessão confirmada (ou de volta de offline): envia o que ficou pendente e busca o progresso.
  useEffect(() => {
    if (session?.kind === 'authenticated') {
      startProgressSync();
      startStatsSync();
      // confere os downloads com o servidor (remove os apagados, marca versão nova/arquivo sumido)
      startDownloadsSync();
      // reabre no último episódio (pausado); a posição espera o pull que startProgressSync acabou de iniciar
      void restoreLastPlayed();
    }
  }, [session?.kind]);

  // Downloads automáticos por tema: só com a sessão confirmada (e só com o app aberto).
  useEffect(() => {
    if (session?.kind !== 'authenticated') return;
    startAutoDownload();
    return () => pauseAutoDownload();
  }, [session?.kind]);

  // Offline com cookie válido: ao voltar a rede, confirma a sessão de novo.
  useEffect(() => {
    if (session?.kind !== 'offline') return;
    // sem servidor: reabre no último episódio se ele estiver baixado (usa o índice offline)
    void restoreLastPlayed();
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
          <FavoriteNotice />
          {!fullPlayer && <MiniPlayer />}
          {!fullPlayer && <BottomNav />}
        </div>
      </OfflineContext.Provider>
    </UserContext.Provider>
  );
}

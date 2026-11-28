import { createContext, useContext, useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { me } from '../api';
import { usePlayerState } from '../player/playerStore';
import { BottomNav } from './BottomNav';
import { CoverImage } from './CoverImage';
import { PlayIcon } from './Icons';

const UserContext = createContext<string>('');
export const useUser = () => useContext(UserContext);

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
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const { current } = usePlayerState();
  useEffect(() => {
    me().then(
      (r) => setUser(r.username),
      () => setUser(null),
    );
  }, []);
  if (user === undefined) return <div className="boot">Carregando…</div>;
  if (user === null) return <Navigate to="/login" replace />;
  return (
    <UserContext.Provider value={user}>
      <div className={current ? 'app has-mini' : 'app'}>
        <main className="main">
          <Outlet />
        </main>
        <MiniBar />
        <BottomNav />
      </div>
    </UserContext.Provider>
  );
}

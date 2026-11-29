import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { Layout } from './components/Layout';
import { Downloads } from './pages/Downloads';
import { Episode } from './pages/Episode';
import { Home } from './pages/Home';
import { Library } from './pages/Library';
import { Login } from './pages/Login';
import { PlayerScreen } from './pages/PlayerScreen';
import { Settings } from './pages/Settings';
import { Stats } from './pages/Stats';
import { Topic } from './pages/Topic';
import { EmptyState } from './components/States';
import { isPlaying } from './player/playerStore';
import { shouldApplyUpdate } from './update';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/">
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="biblioteca" element={<Library />} />
          <Route path="downloads" element={<Downloads />} />
          <Route path="ajustes" element={<Settings />} />
          <Route path="escuta" element={<Stats />} />
          <Route path="tema/:id" element={<Topic />} />
          <Route path="episodio/:id" element={<Episode />} />
          <Route path="player" element={<PlayerScreen />} />
          <Route
            path="*"
            element={
              <div className="page">
                <EmptyState title="Página não encontrada" />
              </div>
            }
          />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);

// Atualização do app (registerType 'prompt': o plugin avisa via onNeedRefresh e só
// ativa o SW novo quando chamamos updateSW). A decisão de QUANDO aplicar é pura
// (shouldApplyUpdate): nunca com áudio tocando; em segundo plano ou na abertura/reabertura
// sim. Verificação periódica a cada 30 min para apps que ficam dias em segundo plano.
if (import.meta.env.PROD) {
  let updateAvailable = false;
  const check = (coldStart: boolean) => {
    if (
      shouldApplyUpdate({
        updateAvailable,
        isPlaying: isPlaying(),
        visibility: document.visibilityState === 'hidden' ? 'hidden' : 'visible',
        coldStart,
      })
    ) {
      updateAvailable = false;
      void updateSW(true);
    }
  };
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      updateAvailable = true;
      // logo após abrir (SW já esperando) conta como abertura a frio; achada no meio do uso,
      // espera o app ir para segundo plano ou ser reaberto
      check(performance.now() < 15_000);
    },
    onRegisteredSW(_url, registration) {
      if (registration) setInterval(() => void registration.update().catch(() => undefined), 30 * 60 * 1000);
    },
  });
  document.addEventListener('visibilitychange', () => {
    check(document.visibilityState === 'visible');
  });
}

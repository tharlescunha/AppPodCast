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
import { Settings } from './pages/Settings';
import { Topic } from './pages/Topic';
import { EmptyState } from './components/States';
import { getPlayerState } from './player/playerStore';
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
          <Route path="tema/:id" element={<Topic />} />
          <Route path="episodio/:id" element={<Episode />} />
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

// Atualização automática do app. Nova versão: ativa na hora se nada está tocando;
// com um episódio em reprodução, espera (reiniciar a página cortaria o áudio) e é
// aplicada na próxima abertura. A Task 15 pode refinar o "quando é seguro".
if (import.meta.env.PROD) {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      if (!getPlayerState().current) void updateSW(true);
    },
  });
}

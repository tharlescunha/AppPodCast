import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { CreateFromText } from './pages/CreateFromText';
import { Dashboard } from './pages/Dashboard';
import { EpisodeEdit } from './pages/EpisodeEdit';
import { Episodes } from './pages/Episodes';
import { Login } from './pages/Login';
import { Settings } from './pages/Settings';
import { Topics } from './pages/Topics';
import { Upload } from './pages/Upload';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/admin">
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="episodes" element={<Episodes />} />
          <Route path="episodes/:id" element={<EpisodeEdit />} />
          <Route path="topics" element={<Topics />} />
          <Route path="upload" element={<Upload />} />
          <Route path="criar-do-texto" element={<CreateFromText />} />
          <Route path="ajustes" element={<Settings />} />
          <Route path="*" element={<p className="empty">Página não encontrada.</p>} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);

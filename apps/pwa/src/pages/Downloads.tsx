import { EmptyState } from '../components/States';

/** Placeholder: a Task 16 implementa os downloads (episódios offline). */
export function Downloads() {
  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Downloads</h1>
      </header>
      <EmptyState title="Em breve">
        Aqui ficarão os episódios salvos para ouvir sem internet.
      </EmptyState>
    </div>
  );
}

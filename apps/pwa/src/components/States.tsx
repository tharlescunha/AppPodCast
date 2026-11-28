import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api';

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-glyph" aria-hidden="true">♪</span>
      <h2>{title}</h2>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline || !(error instanceof ApiError)) {
    // sem rede (fetch rejeitou): em vez de um erro genérico, leva aos episódios baixados
    return (
      <div className="empty-state" role="alert">
        <span className="empty-glyph" aria-hidden="true">!</span>
        <h2>Você está sem conexão.</h2>
        <p className="muted">Veja seus downloads.</p>
        <Link to="/downloads" className="btn btn-primary">
          Ir para Downloads
        </Link>
        <button type="button" className="btn" onClick={onRetry}>
          Tentar de novo
        </button>
      </div>
    );
  }
  const msg = error.status === 404 ? 'Não encontramos isso.' : 'Algo deu errado ao carregar.';
  return (
    <div className="empty-state" role="alert">
      <span className="empty-glyph" aria-hidden="true">!</span>
      <h2>{msg}</h2>
      {error.status !== 404 && (
        <button type="button" className="btn" onClick={onRetry}>
          Tentar de novo
        </button>
      )}
    </div>
  );
}

export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <ul className="ep-list" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="ep-row">
          <div className="ep-main">
            <span className="skeleton" style={{ width: 56, height: 56, borderRadius: 10 }} />
            <span className="ep-text">
              <span className="skeleton" style={{ height: 14, width: '85%' }} />
              <span className="skeleton" style={{ height: 12, width: '45%' }} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function CardsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="topic-grid" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="topic-card">
          <span className="skeleton" style={{ aspectRatio: '1', borderRadius: 14 }} />
          <span className="skeleton" style={{ height: 14, width: '70%' }} />
        </div>
      ))}
    </div>
  );
}

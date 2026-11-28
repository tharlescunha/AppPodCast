import { useNavigate } from 'react-router-dom';
import { BackIcon } from './Icons';

/** Barra fixa das telas internas, com botão de voltar de 44x44 e respeito ao notch. */
export function TopBar({ title }: { title?: string }) {
  const navigate = useNavigate();
  const canGoBack = (window.history.state as { idx?: number } | null)?.idx;
  return (
    <div className="top-bar">
      <button
        type="button"
        className="icon-btn"
        aria-label="Voltar"
        onClick={() => (canGoBack ? navigate(-1) : navigate('/', { replace: true }))}
      >
        <BackIcon />
      </button>
      {title && <span className="top-title truncate">{title}</span>}
    </div>
  );
}

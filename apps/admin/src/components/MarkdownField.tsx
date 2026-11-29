import { useId, useMemo, useState } from 'react';
import { renderMarkdownPreview } from '../markdownPreview';

/** Campo de texto Markdown com alternância Editar/Prévia (a prévia usa o mesmo subconjunto seguro do app). */
export function MarkdownField({
  label,
  hint,
  value,
  onChange,
  rows,
  error,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  rows: number;
  error?: string;
}) {
  const [preview, setPreview] = useState(false);
  const labelId = useId();
  const inputId = useId();
  const nodes = useMemo(() => (preview ? renderMarkdownPreview(value) : []), [preview, value]);

  return (
    <div className="field">
      <div className="md-head">
        <label id={labelId} htmlFor={preview ? undefined : inputId} className="md-label">
          {label} {hint && <small>{hint}</small>}
        </label>
        <div className="seg" role="group" aria-label={`Modo de ${label}`}>
          <button type="button" className="btn btn-sm" aria-pressed={!preview} onClick={() => setPreview(false)}>
            Editar
          </button>
          <button type="button" className="btn btn-sm" aria-pressed={preview} onClick={() => setPreview(true)}>
            Prévia
          </button>
        </div>
      </div>
      {preview ? (
        <div className="md-preview md" role="region" aria-labelledby={labelId} style={{ minHeight: `${rows * 1.5}em` }}>
          {nodes.length > 0 ? nodes : <p className="muted">Nada para mostrar.</p>}
        </div>
      ) : (
        <textarea
          id={inputId}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error}
        />
      )}
      {error && <em className="field-error">{error}</em>}
    </div>
  );
}

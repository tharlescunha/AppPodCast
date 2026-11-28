import { useEffect, useState } from 'react';
import { coverSize, defaultCover } from '../cover';

/** Capa quadrada; sem imagem (ou se falhar) vira gradiente + iniciais. */
export function CoverImage({
  url,
  name,
  size,
  hint = 200,
  className = '',
}: {
  url: string | null;
  name: string;
  /** lado em px CSS (escolhe a variante 256/512/1024); omitido = preenche o container */
  size?: number;
  /** largura aproximada em px CSS quando `size` é omitido (escolhe a variante da imagem) */
  hint?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const dpr = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 3);
  const style = size ? { width: size, height: size, fontSize: Math.max(12, size * 0.34) } : undefined;
  if (url && !failed) {
    return (
      <img
        className={`cover ${className}`}
        style={style}
        src={coverSize(url, size ?? hint, dpr) ?? url}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  }
  const d = defaultCover(name);
  return (
    <span
      className={`cover cover-default ${className}`}
      style={{ ...style, background: d.background }}
      aria-hidden="true"
    >
      {d.initials}
    </span>
  );
}

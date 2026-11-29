import { useMemo } from 'react';
import { renderMarkdown } from '../lib/markdown';

/** Descrição e roteiro dos episódios (Markdown seguro, sem HTML cru). */
export function Markdown({ source, className }: { source: string; className?: string }) {
  const nodes = useMemo(() => renderMarkdown(source), [source]);
  return <div className={className ? `md ${className}` : 'md'}>{nodes}</div>;
}

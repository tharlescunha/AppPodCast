/**
 * Resposta HTTP com suporte a Range a partir de um corpo já em mãos (o download guardado no
 * Cache Storage). PURO: nenhuma API do navegador além de Response/Blob.
 *
 * A interpretação do cabeçalho espelha `parseRange` do servidor (apps/api/src/media/audio-route.ts),
 * para que arrastar a barra se comporte igual online e offline:
 * - sem Range, ou multi-range (`bytes=0-1,5-6`): 200 com o arquivo inteiro;
 * - `bytes=N-M`, `bytes=N-` e `bytes=-N` (sufixo): 206, com M limitado a size-1;
 * - malformado, unidade desconhecida ou insatisfazível (`bytes=-0`, início >= tamanho,
 *   início > fim): 416 com Content-Range "bytes asterisco-barra-tamanho".
 */
type Parsed = { kind: 'full' } | { kind: 'invalid' } | { kind: 'range'; start: number; end: number };

function parse(header: string | null, size: number): Parsed {
  if (header === null) return { kind: 'full' };
  const m = /^\s*bytes\s*=\s*(.*)$/i.exec(header);
  if (!m) return { kind: 'invalid' };
  const spec = m[1]!.trim();
  if (spec.includes(',')) return { kind: 'full' };
  const parts = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
  if (!parts || (parts[1] === '' && parts[2] === '')) return { kind: 'invalid' };
  const a = parts[1]!;
  const b = parts[2]!;
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return { kind: 'invalid' };
    return { kind: 'range', start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: 'invalid' };
  if (b === '') return { kind: 'range', start, end: size - 1 };
  const end = Number(b);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'invalid' };
  return { kind: 'range', start, end: Math.min(end, size - 1) };
}

function sizeOf(body: Blob | ArrayBuffer): number {
  return body instanceof Blob ? body.size : body.byteLength;
}

/**
 * `body` pode ser um Blob (preferido: vem do disco, `slice` não copia nada na memória) ou um
 * ArrayBuffer. `contentType` vai no `Content-Type` das respostas 200/206.
 */
export function sliceRange(body: Blob | ArrayBuffer, rangeHeader: string | null, contentType: string): Response {
  const size = sizeOf(body);
  const range = parse(rangeHeader, size);
  if (range.kind === 'invalid') {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } });
  }
  const headers: Record<string, string> = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes' };
  if (range.kind === 'full') {
    headers['Content-Length'] = String(size);
    return new Response(body, { status: 200, headers });
  }
  const { start, end } = range;
  headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  headers['Content-Length'] = String(end - start + 1);
  // Blob.slice não carrega o arquivo na memória; ArrayBuffer.slice copia só o pedaço pedido.
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

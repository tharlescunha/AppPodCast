/** Capa padrão: gradiente determinístico + iniciais (usada quando não há imagem). */
function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function defaultCover(name: string): { background: string; initials: string } {
  const clean = name.trim();
  const words = clean.split(/\s+/).filter(Boolean);
  let initials: string;
  if (words.length === 0) initials = '♪';
  else if (words.length === 1) initials = [...words[0]!].slice(0, 2).join('').toUpperCase();
  else initials = words.slice(0, 2).map((w) => [...w][0]!).join('').toUpperCase();

  const h = hash(clean.toLowerCase());
  const hue1 = h % 360;
  const hue2 = (hue1 + 40 + ((h >>> 9) % 60)) % 360;
  const angle = 120 + ((h >>> 17) % 60);
  return {
    background: `linear-gradient(${angle}deg, hsl(${hue1} 55% 38%), hsl(${hue2} 60% 24%))`,
    initials,
  };
}

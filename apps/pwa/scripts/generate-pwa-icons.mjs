// Gera os ícones do PWA em public/icons/ (png). Uso: npm run icons -w @appodcast/pwa
// `sharp` vem do próprio workspace (devDependency) ou do node_modules da raiz.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

/**
 * Marca: fones de ouvido com uma onda sonora no meio, sobre gradiente âmbar.
 * `scale` reduz o glifo para caber na zona segura dos ícones maskable (80% central).
 * `rounded` desenha o fundo como quadrado arredondado (ícones "any"); sem ele o fundo
 * vai de ponta a ponta (maskable e apple-touch-icon, que o sistema recorta sozinho).
 */
function svg({ rounded, scale }) {
  const bg = rounded
    ? '<rect width="512" height="512" rx="112" fill="url(#g)"/>'
    : '<rect width="512" height="512" fill="url(#g)"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffc247"/>
      <stop offset="1" stop-color="#e8742a"/>
    </linearGradient>
  </defs>
  ${bg}
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" fill="none" stroke="#1a1304" stroke-linecap="round" stroke-linejoin="round">
    <path d="M118 320v-62c0-82 62-146 138-146s138 64 138 146v62" stroke-width="30"/>
    <rect x="98" y="290" width="62" height="112" rx="26" fill="#1a1304" stroke="none"/>
    <rect x="352" y="290" width="62" height="112" rx="26" fill="#1a1304" stroke="none"/>
    <path d="M214 290v62M256 262v118M298 290v62" stroke-width="26"/>
  </g>
</svg>`;
}

const targets = [
  { file: 'icon-192.png', size: 192, rounded: true, scale: 1 },
  { file: 'icon-512.png', size: 512, rounded: true, scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, rounded: false, scale: 0.72 },
  { file: 'apple-touch-icon.png', size: 180, rounded: false, scale: 0.86 },
];

await mkdir(out, { recursive: true });
for (const t of targets) {
  const png = await sharp(Buffer.from(svg(t)), { density: 384 })
    .resize(t.size, t.size)
    .png({ compressionLevel: 9 })
    .toBuffer();
  await writeFile(join(out, t.file), png);
  console.log(`icons/${t.file} (${t.size}x${t.size}, ${png.length} bytes)`);
}

// Capa padrão do feed RSS (Apple Podcasts pede jpeg quadrado de 1400 a 3000 px): fica na API,
// que a serve atrás do token em /feed/<token>/capa/default?size=1400.
const feedAssets = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'api', 'assets');
await mkdir(feedAssets, { recursive: true });
const feedJpg = await sharp(Buffer.from(svg({ rounded: false, scale: 0.86 })), { density: 384 })
  .resize(1400, 1400)
  .jpeg({ quality: 85, progressive: false })
  .toBuffer();
await writeFile(join(feedAssets, 'feed-default-1400.jpg'), feedJpg);
console.log(`api/assets/feed-default-1400.jpg (1400x1400, ${feedJpg.length} bytes)`);

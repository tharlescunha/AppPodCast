import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // os testes compartilham um único banco de dados
    fileParallelism: false,
    // uploads dependem de janelas de tempo curtas e do ffprobe: sob carga 5 s (padrao) nao basta
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});

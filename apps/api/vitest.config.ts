import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // os testes compartilham um único banco de dados
    fileParallelism: false,
  },
});

import { describe, expect, it } from 'vitest';
import { shouldApplyUpdate } from './update';

describe('shouldApplyUpdate', () => {
  it('sem atualização pendente: nunca', () => {
    expect(shouldApplyUpdate({ updateAvailable: false, isPlaying: false, visibility: 'hidden' })).toBe(false);
    expect(shouldApplyUpdate({ updateAvailable: false, isPlaying: false, visibility: 'visible', coldStart: true })).toBe(false);
  });
  it('tocando: nunca, em nenhuma visibilidade (recarregar cortaria o áudio)', () => {
    for (const visibility of ['visible', 'hidden'] as const) {
      expect(shouldApplyUpdate({ updateAvailable: true, isPlaying: true, visibility })).toBe(false);
      expect(shouldApplyUpdate({ updateAvailable: true, isPlaying: true, visibility, coldStart: true })).toBe(false);
    }
  });
  it('app em segundo plano e parado: aplica', () => {
    expect(shouldApplyUpdate({ updateAvailable: true, isPlaying: false, visibility: 'hidden' })).toBe(true);
  });
  it('app em uso (visível) e parado: espera, para não recarregar na mão do usuário', () => {
    expect(shouldApplyUpdate({ updateAvailable: true, isPlaying: false, visibility: 'visible' })).toBe(false);
  });
  it('abertura a frio ou reabertura: aplica mesmo visível', () => {
    expect(shouldApplyUpdate({ updateAvailable: true, isPlaying: false, visibility: 'visible', coldStart: true })).toBe(true);
  });
});

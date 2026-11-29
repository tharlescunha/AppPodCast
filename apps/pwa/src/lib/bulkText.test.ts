import { describe, expect, it } from 'vitest';
import { confirmText, progressText, shouldAnnounce, summaryText } from './bulkText';

const f = (n: number) => Array.from({ length: n }, (_, i) => 'e' + i);

describe('bulkText', () => {
  it('confirmação com a contagem (singular e plural)', () => {
    expect(confirmText(12, 'heard')).toBe('Marcar 12 episódios como ouvidos?');
    expect(confirmText(1, 'heard')).toBe('Marcar 1 episódio como ouvido?');
  });

  it('"não ouvidos" avisa que a posição é zerada', () => {
    const t = confirmText(3, 'unheard');
    expect(t).toMatch(/^Marcar 3 episódios como não ouvidos\?/);
    expect(t).toMatch(/posição.*zerada/);
    expect(confirmText(1, 'unheard')).toMatch(/^Marcar 1 episódio como não ouvido\?/);
  });

  it('progresso "12 de 40"', () => {
    expect(progressText(12, 40)).toBe('12 de 40');
  });

  it('resumo: tudo certo, com falhas, cancelado', () => {
    expect(summaryText({ total: 40, done: 40, failed: f(0), cancelled: false })).toBe('40 marcados');
    expect(summaryText({ total: 1, done: 1, failed: f(0), cancelled: false })).toBe('1 marcado');
    expect(summaryText({ total: 40, done: 38, failed: f(2), cancelled: false })).toBe('38 marcados, 2 falharam');
    expect(summaryText({ total: 40, done: 39, failed: f(1), cancelled: false })).toBe('39 marcados, 1 falhou');
    expect(summaryText({ total: 40, done: 12, failed: f(0), cancelled: true })).toBe('Cancelado: 12 de 40 marcados');
    expect(summaryText({ total: 40, done: 10, failed: f(2), cancelled: true })).toBe(
      'Cancelado: 10 de 40 marcados, 2 falharam',
    );
  });

  it('anuncia para leitor de tela só a cada 10 e no fim (não a cada episódio)', () => {
    const spoken = Array.from({ length: 40 }, (_, i) => i + 1).filter((n) => shouldAnnounce(n, 40));
    expect(spoken).toEqual([10, 20, 30, 40]);
    expect(shouldAnnounce(3, 3)).toBe(true);
    expect(shouldAnnounce(1, 3)).toBe(false);
  });
});

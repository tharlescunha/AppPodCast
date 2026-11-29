import { describe, expect, it } from 'vitest';
import { confirmText, needsOfflineNote, progressText, shouldAnnounce, summaryText } from './bulkText';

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

  it('confirmação cita o episódio que está tocando e o modo offline/lista antiga', () => {
    const k = confirmText(5, 'heard', { keptCurrent: true });
    expect(k).toContain('O episódio que está tocando não será alterado.');
    expect(confirmText(5, 'heard')).not.toContain('tocando');
    const off = confirmText(5, 'unheard', { offline: true });
    expect(off).toContain('Sem conexão: as marcações serão sincronizadas ao reconectar e episódios novos não entram.');
    expect(off).toMatch(/posição.*zerada/);
    expect(confirmText(5, 'heard')).not.toContain('Sem conexão');
  });

  it('needsOfflineNote: sem rede ou lista antiga (última carga falhou)', () => {
    expect(needsOfflineNote({ online: true, stale: false })).toBe(false);
    expect(needsOfflineNote({ online: false, stale: false })).toBe(true);
    expect(needsOfflineNote({ online: true, stale: true })).toBe(true);
  });

  it('resumo: na fila para sincronizar e episódio mantido', () => {
    expect(summaryText({ total: 3, done: 3, failed: [], kept: [], cancelled: false, queued: 3 })).toBe(
      '3 marcados (na fila para sincronizar)',
    );
    expect(summaryText({ total: 3, done: 2, failed: [], kept: ['x'], cancelled: false })).toBe(
      '2 marcados. 1 episódio em reprodução foi mantido',
    );
    expect(summaryText({ total: 3, done: 2, failed: ['y'], kept: ['x'], cancelled: false, queued: 1 })).toBe(
      '2 marcados (na fila para sincronizar), 1 falhou. 1 episódio em reprodução foi mantido',
    );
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

import { describe, expect, it, vi } from 'vitest';
import {
  AutoDownloadPrefs,
  AutoDownloadStatusStore,
  DEFAULT_LIMIT_GB,
  MAX_DISMISSED,
  autoTopicKey,
} from './autoDownloadState';

function memStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe('autoTopicKey', () => {
  it('a rota sem-tema vira a chave especial none', () => {
    expect(autoTopicKey('sem-tema')).toBe('none');
    expect(autoTopicKey('none')).toBe('none');
    expect(autoTopicKey('abc')).toBe('abc');
  });
});

describe('AutoDownloadPrefs', () => {
  it('padrões: nenhum tema, limite de 2 GB, nada dispensado', () => {
    const p = new AutoDownloadPrefs(() => memStorage());
    expect(p.getSnapshot().topics).toEqual({});
    expect(p.getSnapshot().limitGB).toBe(DEFAULT_LIMIT_GB);
    expect(p.limitBytes()).toBe(2 * 1024 ** 3);
    expect(p.getSnapshot().dismissed).toEqual([]);
  });

  it('snapshots são estáveis e só mudam de identidade quando algo muda', () => {
    const p = new AutoDownloadPrefs(() => memStorage());
    const a = p.getSnapshot();
    expect(p.getSnapshot()).toBe(a);
    p.setTopic('t1', true);
    const b = p.getSnapshot();
    expect(b).not.toBe(a);
    p.setTopic('t1', true); // sem mudança
    expect(p.getSnapshot()).toBe(b);
    p.setLimitGB(2); // já era 2
    expect(p.getSnapshot()).toBe(b);
  });

  it('liga e desliga temas, notifica ouvintes e persiste', () => {
    const st = memStorage();
    const p = new AutoDownloadPrefs(() => st);
    const l = vi.fn();
    p.subscribe(l);
    p.setTopic('t1', true);
    p.setTopic('none', true);
    expect(p.enabledTopics()).toEqual(['t1', 'none']);
    expect(p.isEnabled('t1')).toBe(true);
    p.setTopic('t1', false);
    expect(p.isEnabled('t1')).toBe(false);
    expect(l).toHaveBeenCalledTimes(3);
    const again = new AutoDownloadPrefs(() => st);
    expect(again.enabledTopics()).toEqual(['none']);
  });

  it('limite: 1/2/5/10/20 GB ou sem limite (persiste inclusive o "sem limite")', () => {
    const st = memStorage();
    const p = new AutoDownloadPrefs(() => st);
    p.setLimitGB(5);
    expect(p.limitBytes()).toBe(5 * 1024 ** 3);
    p.setLimitGB(null);
    expect(p.limitBytes()).toBeNull();
    expect(new AutoDownloadPrefs(() => st).limitBytes()).toBeNull();
    p.setLimitGB(7); // valor fora das opções é ignorado
    expect(p.getSnapshot().limitGB).toBeNull();
  });

  it('tombstones: dismiss, undismiss e limpeza ao ligar o tema', () => {
    const p = new AutoDownloadPrefs(() => memStorage());
    p.dismiss('e1');
    p.dismiss('e1');
    p.dismiss('e2');
    expect(p.getSnapshot().dismissed).toEqual(['e1', 'e2']);
    expect(p.isDismissed('e1')).toBe(true);
    p.undismiss(['e1']);
    expect(p.isDismissed('e1')).toBe(false);
    p.setTopic('t', true, ['e2']); // ligar de novo é uma decisão nova: o que o ouvinte tinha removido volta
    expect(p.isDismissed('e2')).toBe(false);
  });

  it('o conjunto de tombstones é limitado (descarta os mais antigos)', () => {
    const p = new AutoDownloadPrefs(() => memStorage());
    for (let i = 0; i < MAX_DISMISSED + 10; i++) p.dismiss(`e${i}`);
    const d = p.getSnapshot().dismissed;
    expect(d.length).toBe(MAX_DISMISSED);
    expect(d[0]).toBe('e10');
    expect(p.isDismissed('e0')).toBe(false);
  });

  it('armazenamento que lança: funciona em memória, sem exceção', () => {
    const boom = {
      getItem: () => {
        throw new Error('negado');
      },
      setItem: () => {
        throw new Error('cheio');
      },
    };
    const p = new AutoDownloadPrefs(() => boom);
    expect(() => p.setTopic('t', true)).not.toThrow();
    expect(p.isEnabled('t')).toBe(true);
    const gone = new AutoDownloadPrefs(() => {
      throw new Error('sem localStorage');
    });
    gone.setLimitGB(10);
    expect(gone.limitBytes()).toBe(10 * 1024 ** 3);
    expect(gone.enabledTopics()).toEqual([]);
  });

  it('JSON corrompido ou de forma errada volta aos padrões', () => {
    for (const raw of ['{nope', '"x"', '[]', '{"topics":5,"limitGB":"x","dismissed":"y"}']) {
      const p = new AutoDownloadPrefs(() => memStorage({ 'appodcast.autoDownload': raw }));
      expect(p.enabledTopics()).toEqual([]);
      expect(p.getSnapshot().limitGB).toBe(DEFAULT_LIMIT_GB);
      expect(p.getSnapshot().dismissed).toEqual([]);
    }
  });
});

describe('AutoDownloadStatusStore', () => {
  it('guarda a última execução, notifica e mantém snapshots estáveis', () => {
    const st = memStorage();
    const s = new AutoDownloadStatusStore(() => st);
    const a = s.getSnapshot();
    expect(a.lastRunAt).toBeNull();
    expect(s.getSnapshot()).toBe(a);
    const l = vi.fn();
    s.subscribe(l);
    s.setCurrent({ id: 'e1', title: 'Um' });
    expect(s.getSnapshot().current?.title).toBe('Um');
    s.record({ at: 123, reason: 'cellular', downloaded: 2, failed: 1 });
    expect(s.getSnapshot()).toMatchObject({ lastRunAt: 123, reason: 'cellular', downloaded: 2, failed: 1, current: null });
    expect(l).toHaveBeenCalledTimes(2);
    const again = new AutoDownloadStatusStore(() => st);
    expect(again.getSnapshot()).toMatchObject({ lastRunAt: 123, reason: 'cellular', running: false });
  });

  it('armazenamento que lança não quebra', () => {
    const s = new AutoDownloadStatusStore(() => {
      throw new Error('x');
    });
    expect(() => s.record({ at: 1, reason: null, downloaded: 0, failed: 0 })).not.toThrow();
    expect(s.getSnapshot().lastRunAt).toBe(1);
  });
});

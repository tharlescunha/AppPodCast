import { describe, expect, it } from 'vitest';
import { SPEEDS, createRateStore, topicKey } from './rates';

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    map: m,
  };
}
const throwing = {
  getItem: (): string | null => {
    throw new Error('no');
  },
  setItem: (): void => {
    throw new Error('no');
  },
};
const KEY = 'appodcast.player.rates';

describe('rates por tema', () => {
  it('topicKey: o id do tema ou "none"', () => {
    expect(topicKey('abc')).toBe('abc');
    expect(topicKey(null)).toBe('none');
    expect(topicKey(undefined)).toBe('none');
  });

  it('sem nada guardado devolve undefined', () => {
    expect(createRateStore(memoryStorage()).get('t1')).toBeUndefined();
  });

  it('guarda por tema e por "Sem tema" (null), em JSON {topicKey: rate}', () => {
    const st = memoryStorage();
    const r = createRateStore(st);
    r.set('t1', 1.5);
    r.set(null, 0.75);
    expect(r.get('t1')).toBe(1.5);
    expect(r.get(null)).toBe(0.75);
    expect(r.get('t2')).toBeUndefined();
    expect(JSON.parse(st.map.get(KEY)!)).toEqual({ t1: 1.5, none: 0.75 });
  });

  it('sobrevive a uma nova instância (lê do storage)', () => {
    const st = memoryStorage();
    createRateStore(st).set('t1', 2);
    expect(createRateStore(st).get('t1')).toBe(2);
  });

  it('clear remove só a entrada do tema', () => {
    const st = memoryStorage();
    const r = createRateStore(st);
    r.set('t1', 1.5);
    r.set('t2', 1.25);
    r.clear('t1');
    expect(r.get('t1')).toBeUndefined();
    expect(r.get('t2')).toBe(1.25);
    expect(JSON.parse(st.map.get(KEY)!)).toEqual({ t2: 1.25 });
  });

  it('só aceita as velocidades permitidas; o resto é ignorado', () => {
    const r = createRateStore(memoryStorage());
    for (const bad of [0, -1, 3, 1.3, Number.NaN, Infinity, '1.5' as unknown as number]) {
      r.set('t1', bad);
      expect(r.get('t1')).toBeUndefined();
    }
    for (const ok of SPEEDS) {
      r.set('t1', ok);
      expect(r.get('t1')).toBe(ok);
    }
  });

  it('valor inválido não apaga o que já existia', () => {
    const r = createRateStore(memoryStorage());
    r.set('t1', 1.5);
    r.set('t1', 9);
    expect(r.get('t1')).toBe(1.5);
  });

  it('conteúdo guardado inválido é descartado por entrada (JSON ruim, tipos errados, __proto__)', () => {
    const st = memoryStorage({ [KEY]: '{"a":1.5,"b":9,"c":"2","none":1.25,"__proto__":1.5}' });
    const r = createRateStore(st);
    expect(r.get('a')).toBe(1.5);
    expect(r.get('b')).toBeUndefined();
    expect(r.get('c')).toBeUndefined();
    expect(r.get(null)).toBe(1.25);
    expect(r.get('__proto__')).toBeUndefined();
    for (const raw of ['{', 'null', '[1,2]', '"x"', '5']) {
      expect(createRateStore(memoryStorage({ [KEY]: raw })).get('a')).toBeUndefined();
    }
  });

  it('storage que lança: cai para a memória e não quebra', () => {
    const r = createRateStore(throwing);
    expect(() => r.set('t1', 1.5)).not.toThrow();
    expect(r.get('t1')).toBe(1.5);
    expect(() => r.clear('t1')).not.toThrow();
    expect(r.get('t1')).toBeUndefined();
  });

  it('sem storage (null): só memória', () => {
    const r = createRateStore(null);
    r.set(null, 1.75);
    expect(r.get(null)).toBe(1.75);
  });

  it('gravar uma entrada preserva as outras já guardadas por outra aba', () => {
    const st = memoryStorage();
    const a = createRateStore(st);
    const b = createRateStore(st);
    a.set('t1', 1.5);
    b.set('t2', 2);
    expect(JSON.parse(st.map.get(KEY)!)).toEqual({ t1: 1.5, t2: 2 });
  });
});

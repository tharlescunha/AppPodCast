import { describe, expect, it } from 'vitest';
import { LAST_TOPIC_KEY, moveItem, readLastTopic, sortTopics, writeLastTopic } from './topics';

const t = (id: string, name: string) => ({ id, name });

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const throwing = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

describe('sortTopics', () => {
  it('ordena por nome em pt-BR sem alterar a lista original', () => {
    const src = [t('1', 'política'), t('2', 'Agronomia'), t('3', 'Álgebra'), t('4', 'zootecnia')];
    expect(sortTopics(src).map((x) => x.name)).toEqual(['Agronomia', 'Álgebra', 'política', 'zootecnia']);
    expect(src[0]!.name).toBe('política');
  });
});

describe('último tema escolhido', () => {
  const topics = [t('T1', 'A'), t('T2', 'B')];
  it('devolve o id lembrado quando o tema ainda existe', () => {
    expect(readLastTopic(topics, store({ [LAST_TOPIC_KEY]: 'T2' }))).toBe('T2');
  });
  it('tema que não existe mais: Sem tema', () => {
    expect(readLastTopic(topics, store({ [LAST_TOPIC_KEY]: 'GONE' }))).toBeNull();
  });
  it('nada lembrado ou storage indisponível: Sem tema', () => {
    expect(readLastTopic(topics, store())).toBeNull();
    expect(readLastTopic(topics, throwing)).toBeNull();
    expect(readLastTopic(topics, undefined)).toBeNull();
  });
  it('grava e remove (null); nunca lança', () => {
    const s = store();
    writeLastTopic('T1', s);
    expect(s.m.get(LAST_TOPIC_KEY)).toBe('T1');
    writeLastTopic(null, s);
    expect(s.m.has(LAST_TOPIC_KEY)).toBe(false);
    expect(() => writeLastTopic('T1', throwing)).not.toThrow();
  });
  it('a chave usa o prefixo do painel', () => {
    expect(LAST_TOPIC_KEY.startsWith('appodcast-admin:')).toBe(true);
  });
});

describe('moveItem', () => {
  it('troca com o vizinho sem alterar a lista original', () => {
    const src = ['a', 'b', 'c'];
    expect(moveItem(src, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(src, 1, 1)).toEqual(['a', 'c', 'b']);
    expect(src).toEqual(['a', 'b', 'c']);
  });
  it('nos limites devolve null', () => {
    expect(moveItem(['a', 'b'], 0, -1)).toBeNull();
    expect(moveItem(['a', 'b'], 1, 1)).toBeNull();
    expect(moveItem(['a'], 3, 1)).toBeNull();
  });
});

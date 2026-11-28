import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it } from 'vitest';
import { PlayQueue } from './queue';

function ep(id: string): EpisodeDTO {
  return { id, title: `Ep ${id}`, topicId: 't', order: 0 } as unknown as EpisodeDTO;
}
const list = (...ids: string[]) => ids.map(ep);

describe('PlayQueue', () => {
  it('current() é o episódio inicial', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'b', 'off');
    expect(q.current()?.id).toBe('b');
  });

  it('next() segue a ordem da lista e move o cursor', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'a', 'off');
    expect(q.next()?.id).toBe('b');
    expect(q.current()?.id).toBe('b');
    expect(q.next()?.id).toBe('c');
  });

  it("repeat 'off' no último: next() devolve null e o cursor não muda", () => {
    const q = new PlayQueue(list('a', 'b'), 'b', 'off');
    expect(q.next()).toBeNull();
    expect(q.current()?.id).toBe('b');
  });

  it("repeat 'topic' no último volta ao primeiro", () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'c', 'topic');
    expect(q.next()?.id).toBe('a');
    expect(q.current()?.id).toBe('a');
  });

  it("repeat 'episode': next() automático devolve o mesmo episódio", () => {
    const q = new PlayQueue(list('a', 'b'), 'a', 'episode');
    expect(q.next()?.id).toBe('a');
    expect(q.current()?.id).toBe('a');
  });

  it("repeat 'episode': next() manual ignora o repeat e segue a lista (no último, null)", () => {
    const q = new PlayQueue(list('a', 'b'), 'a', 'episode');
    expect(q.next({ manual: true })?.id).toBe('b');
    expect(q.next({ manual: true })).toBeNull();
    expect(q.current()?.id).toBe('b');
  });

  it('peekNext não move o cursor', () => {
    const q = new PlayQueue(list('a', 'b'), 'a', 'off');
    expect(q.peekNext()?.id).toBe('b');
    expect(q.current()?.id).toBe('a');
    expect(new PlayQueue(list('a'), 'a', 'off').peekNext()).toBeNull();
  });

  it('prev() volta um e, no primeiro, devolve o primeiro', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'c', 'off');
    expect(q.prev().id).toBe('b');
    expect(q.prev().id).toBe('a');
    expect(q.prev().id).toBe('a');
    expect(q.current()?.id).toBe('a');
  });

  it('setRepeat muda o comportamento do next()', () => {
    const q = new PlayQueue(list('a', 'b'), 'b', 'off');
    expect(q.next()).toBeNull();
    q.setRepeat('topic');
    expect(q.repeat).toBe('topic');
    expect(q.next()?.id).toBe('a');
  });

  it('remove do atual passa para o seguinte', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'b', 'off');
    q.remove('b');
    expect(q.current()?.id).toBe('c');
    expect(q.items().map((e) => e.id)).toEqual(['a', 'c']);
  });

  it('remove do atual sendo o último passa para o anterior', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'c', 'off');
    q.remove('c');
    expect(q.current()?.id).toBe('b');
  });

  it('remove de um item que não é o atual mantém o atual (antes e depois dele)', () => {
    const q = new PlayQueue(list('a', 'b', 'c', 'd'), 'c', 'off');
    q.remove('a');
    expect(q.current()?.id).toBe('c');
    q.remove('d');
    expect(q.current()?.id).toBe('c');
    expect(q.next()).toBeNull();
    expect(q.prev().id).toBe('b');
  });

  it('remove de um id inexistente não faz nada', () => {
    const q = new PlayQueue(list('a', 'b'), 'a', 'off');
    q.remove('zzz');
    expect(q.items()).toHaveLength(2);
  });

  it('fila vazia: current() é null, next() é null, prev() lança erro claro', () => {
    const q = new PlayQueue(list('a'), 'a', 'topic');
    q.remove('a');
    expect(q.isEmpty()).toBe(true);
    expect(q.current()).toBeNull();
    expect(q.next()).toBeNull();
    expect(q.peekNext()).toBeNull();
    expect(() => q.prev()).toThrow(/vazia/);
    expect(new PlayQueue([], 'x', 'off').current()).toBeNull();
  });

  it('lista com um só episódio: todos os modos se comportam', () => {
    const off = new PlayQueue(list('a'), 'a', 'off');
    expect(off.next()).toBeNull();
    expect(off.prev().id).toBe('a');
    const topic = new PlayQueue(list('a'), 'a', 'topic');
    expect(topic.next()?.id).toBe('a');
    const one = new PlayQueue(list('a'), 'a', 'episode');
    expect(one.next()?.id).toBe('a');
    expect(one.next({ manual: true })).toBeNull();
  });

  it('startId fora da lista: usa o primeiro item', () => {
    const q = new PlayQueue(list('a', 'b'), 'zzz', 'off');
    expect(q.current()?.id).toBe('a');
  });

  it('PlayQueue.from prepende o episódio quando ele não está na lista', () => {
    const q = PlayQueue.from(ep('x'), list('a', 'b'), 'off');
    expect(q.items().map((e) => e.id)).toEqual(['x', 'a', 'b']);
    expect(q.current()?.id).toBe('x');
    const inList = PlayQueue.from(ep('b'), list('a', 'b'), 'off');
    expect(inList.items()).toHaveLength(2);
    expect(inList.current()?.id).toBe('b');
  });

  it('replaceItems troca a lista mantendo o episódio atual', () => {
    const q = PlayQueue.from(ep('b'), [ep('b')], 'off');
    q.replaceItems(list('a', 'b', 'c'));
    expect(q.current()?.id).toBe('b');
    expect(q.next()?.id).toBe('c');
    expect(q.prev().id).toBe('b');
  });

  it('replaceItems sem o atual na nova lista é ignorado', () => {
    const q = new PlayQueue(list('a', 'b'), 'a', 'off');
    q.replaceItems(list('x', 'y'));
    expect(q.items().map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('jumpTo posiciona o cursor', () => {
    const q = new PlayQueue(list('a', 'b', 'c'), 'a', 'off');
    expect(q.jumpTo('c')?.id).toBe('c');
    expect(q.jumpTo('zzz')).toBeNull();
    expect(q.current()?.id).toBe('c');
  });
});

import { describe, expect, it } from 'vitest';
import { bulkMoveToTopic, moveDecision } from './bulk';

describe('bulkMoveToTopic', () => {
  it('move em sequência, na ordem dos ids', async () => {
    const log: string[] = [];
    let running = 0;
    let max = 0;
    const r = await bulkMoveToTopic(['a', 'b', 'c'], 'T1', {
      updateEpisode: async (id, patch) => {
        running++;
        max = Math.max(max, running);
        await new Promise((res) => setTimeout(res, 2));
        log.push(`${id}:${String(patch.topicId)}`);
        running--;
        return { id } as never;
      },
    });
    expect(log).toEqual(['a:T1', 'b:T1', 'c:T1']);
    expect(max).toBe(1);
    expect(r).toMatchObject({ ok: ['a', 'b', 'c'], failed: [] });
  });

  it('coleta falhas sem abortar o resto', async () => {
    const r = await bulkMoveToTopic(['a', 'b', 'c'], 'T1', {
      updateEpisode: async (id) => {
        if (id === 'b') throw Object.assign(new Error('Tema não encontrado'), { status: 422 });
        return { id } as never;
      },
    });
    expect(r.ok).toEqual(['a', 'c']);
    expect(r.failed).toEqual([{ id: 'b', message: 'Tema não encontrado' }]);
  });

  it('erro sem mensagem vira texto padrão em português', async () => {
    const r = await bulkMoveToTopic(['a'], null, {
      updateEpisode: async () => {
        throw 'boom';
      },
    });
    expect(r.failed).toEqual([{ id: 'a', message: 'Falha ao mover.' }]);
  });

  it('topicId null remove do tema', async () => {
    const sent: unknown[] = [];
    await bulkMoveToTopic(['a'], null, {
      updateEpisode: async (_id, patch) => {
        sent.push(patch);
        return {} as never;
      },
    });
    expect(sent).toEqual([{ topicId: null }]);
  });

  it('reporta progresso antes e depois de cada item', async () => {
    const seen: Array<[number, number]> = [];
    await bulkMoveToTopic(
      ['a', 'b'],
      'T',
      { updateEpisode: async () => ({}) as never },
      (done, total) => seen.push([done, total]),
    );
    expect(seen).toEqual([[0, 2], [1, 2], [2, 2]]);
  });

  it('devolve os episódios atualizados para a tela trocar as linhas', async () => {
    const r = await bulkMoveToTopic(['a'], 'T', {
      updateEpisode: async (id) => ({ id, topicId: 'T' }) as never,
    });
    expect(r.updated).toEqual([{ id: 'a', topicId: 'T' }]);
  });

  it('lista vazia não chama nada', async () => {
    const r = await bulkMoveToTopic([], 'T', {
      updateEpisode: async () => {
        throw new Error('não deveria');
      },
    });
    expect(r).toEqual({ ok: [], failed: [], updated: [] });
  });
});

describe('moveDecision', () => {
  it('sem escolha (undefined): Mover fica desabilitado', () => {
    expect(moveDecision(undefined, 3, false)).toEqual({ kind: 'disabled' });
  });

  it('sem seleção: desabilitado', () => {
    expect(moveDecision('t1', 0, false)).toEqual({ kind: 'disabled' });
  });

  it('criação de tema aberta: desabilitado, mesmo com tema anterior escolhido', () => {
    expect(moveDecision('t1', 3, true)).toEqual({ kind: 'disabled' });
    expect(moveDecision(null, 3, true)).toEqual({ kind: 'disabled' });
  });

  it('tema escolhido: move direto', () => {
    expect(moveDecision('t1', 3, false)).toEqual({ kind: 'move', topicId: 't1' });
  });

  it('"Sem tema" (null) é escolha explícita e pede confirmação com a contagem', () => {
    expect(moveDecision(null, 1, false)).toEqual({
      kind: 'confirm-remove',
      message: 'Remover o tema de 1 episódio?',
    });
    expect(moveDecision(null, 4, false)).toEqual({
      kind: 'confirm-remove',
      message: 'Remover o tema de 4 episódios?',
    });
  });
});

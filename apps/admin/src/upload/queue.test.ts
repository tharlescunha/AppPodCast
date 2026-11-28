import { describe, expect, it } from 'vitest';
import { UploadQueue, type QueueItem } from './queue';
import { createFakeServer, fileOf } from './fakeServer';

const noSleep = () => Promise.resolve();
const FINAL = ['done', 'error', 'canceled'];

function setup(opts: Parameters<typeof createFakeServer>[0] & { topicPatchTimeoutMs?: number } = { partSize: 4 }) {
  const srv = createFakeServer(opts);
  const q = new UploadQueue({ fetch: srv.fetch, sleep: noSleep, topicPatchTimeoutMs: opts.topicPatchTimeoutMs });
  const history: QueueItem[][] = [];
  q.onChange((items) => history.push(items));
  /** Resolve quando todos os itens estiverem em estado final. */
  const settled = () =>
    new Promise<QueueItem[]>((resolve) => {
      const check = (items: QueueItem[]) => {
        if (items.length && items.every((i) => FINAL.includes(i.status) && !i.applying)) {
          off();
          resolve(items);
        }
      };
      const off = q.onChange(check);
      check(q.getItems());
    });
  return { srv, q, history, settled };
}

describe('UploadQueue', () => {
  it('processa em ordem e marca concluídos com o episódio', async () => {
    const { q, settled } = setup();
    q.add([fileOf('a.mp3', 8), fileOf('b.wav', 4)]);
    const items = await settled();
    expect(items.map((i) => [i.name, i.status])).toEqual([
      ['a.mp3', 'done'],
      ['b.wav', 'done'],
    ]);
    expect(items[0]!.sentBytes).toBe(8);
    expect(items[0]!.size).toBe(8);
    expect(items[0]!.episode?.state).toBe('draft');
    expect(items[1]!.episode?.state).toBe('processing');
  });

  it('um arquivo por vez: nunca dois ativos, na ordem de inserção', async () => {
    const { q, history, settled } = setup();
    q.add([fileOf('a.mp3', 8), fileOf('b.mp3', 8), fileOf('c.mp3', 8)]);
    await settled();
    for (const snap of history) {
      expect(snap.filter((i) => i.status === 'uploading').length).toBeLessThanOrEqual(1);
    }
    const started = history.map((s) => s.find((i) => i.status === 'uploading')?.name).filter(Boolean);
    expect([...new Set(started)]).toEqual(['a.mp3', 'b.mp3', 'c.mp3']);
  });

  it('falha de um item não impede o próximo', async () => {
    const { q, settled } = setup({ partSize: 4, failures: { 'PUT /api/uploads/:id/parts/0': [422] } });
    q.add([fileOf('ruim.mp3', 4), fileOf('bom.mp3', 4)]);
    const items = await settled();
    expect(items[0]!.status).toBe('error');
    expect(items[0]!.error).toBeTruthy();
    expect(items[1]!.status).toBe('done');
  });

  it('arquivo inválido (vazio) vira erro em português e a fila segue', async () => {
    const { q, settled } = setup();
    q.add([fileOf('vazio.mp3', 0), fileOf('ok.mp3', 4)]);
    const items = await settled();
    expect(items[0]).toMatchObject({ status: 'error', error: 'O arquivo está vazio.' });
    expect(items[1]!.status).toBe('done');
  });

  it('retry retoma com o mesmo uploadId (sem novo POST /api/uploads)', async () => {
    const { q, srv, settled } = setup({
      partSize: 4,
      failures: { 'PUT /api/uploads/:id/parts/1': [500, 500, 500] },
    });
    q.add([fileOf('a.mp3', 12)]);
    const first = await settled();
    expect(first[0]!.status).toBe('error');
    const partsBefore = srv.puts(0).length;
    q.retry(first[0]!.id);
    const second = await settled();
    expect(second[0]!.status).toBe('done');
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    expect(srv.puts(0).length).toBe(partsBefore); // parte 0 não foi reenviada
    expect(second[0]!.error).toBeUndefined();
  });

  it('retry com upload sumido (GET 404) começa um novo', async () => {
    const { q, srv, settled } = setup({
      partSize: 4,
      failures: { 'PUT /api/uploads/:id/parts/1': [500, 500, 500] },
    });
    q.add([fileOf('a.mp3', 8)]);
    const first = await settled();
    srv.uploads.clear(); // o servidor descartou o upload
    q.retry(first[0]!.id);
    const second = await settled();
    expect(second[0]!.status).toBe('done');
    expect(srv.count('POST', '/api/uploads')).toBe(2);
  });

  it('cancela item em espera e item enviando', async () => {
    const { q, srv, settled } = setup({ partSize: 4, gate: true });
    q.add([fileOf('a.mp3', 8), fileOf('b.mp3', 8)]);
    await new Promise((r) => setTimeout(r, 20));
    const [a, b] = q.getItems();
    expect(a!.status).toBe('uploading');
    expect(b!.status).toBe('waiting');
    q.cancel(b!.id);
    q.cancel(a!.id);
    srv.release();
    const items = await settled();
    expect(items.map((i) => i.status)).toEqual(['canceled', 'canceled']);
    expect(srv.count('DELETE', '/api/uploads/up1')).toBe(1);
    expect(srv.count('POST', '/api/uploads')).toBe(1);
  });

  it('remove e clearFinished (erros permanecem para tentar de novo)', async () => {
    const { q, settled } = setup({ partSize: 4, failures: { 'POST /api/uploads': [415] } });
    q.add([fileOf('a.mp3', 4), fileOf('b.mp3', 4)]);
    const items = await settled();
    expect(items.map((i) => i.status)).toEqual(['error', 'done']);
    q.clearFinished();
    expect(q.getItems().map((i) => i.name)).toEqual(['a.mp3']);
    q.remove(q.getItems()[0]!.id);
    expect(q.getItems()).toEqual([]);
  });

  it('onChange devolve função que cancela a inscrição', async () => {
    const { q } = setup();
    let n = 0;
    const off = q.onChange(() => n++);
    q.add([fileOf('a.mp3', 4)]);
    off();
    const seen = n;
    await new Promise((r) => setTimeout(r, 30));
    expect(n).toBe(seen);
  });

  it('conclusão incerta: "tentar de novo" não reenvia; "reenviar mesmo assim" cria um novo upload', async () => {
    const { q, srv, settled } = setup({
      partSize: 4,
      failures: { 'POST /api/uploads/:id/complete': ['lost-504'] },
    });
    q.add([fileOf('a.mp3', 8)]);
    const first = await settled();
    expect(first[0]).toMatchObject({ status: 'error', unconfirmed: true });
    expect(first[0]!.error).toMatch(/Confira a lista de episódios/);
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    const putsBefore = srv.puts().length;

    q.retry(first[0]!.id); // continua incerto, sem novo upload nem PUTs
    const second = await settled();
    expect(second[0]).toMatchObject({ status: 'error', unconfirmed: true });
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    expect(srv.puts().length).toBe(putsBefore);

    q.restart(second[0]!.id);
    const third = await settled();
    expect(third[0]).toMatchObject({ status: 'done' });
    expect(third[0]!.unconfirmed).toBeUndefined();
    expect(srv.count('POST', '/api/uploads')).toBe(2);
  });

  it('complete com erro de rede e sucesso interno: um item concluído, um upload', async () => {
    const { q, srv, settled } = setup({
      partSize: 4,
      failures: { 'POST /api/uploads/:id/complete': ['lost-network'] },
    });
    q.add([fileOf('a.mp3', 8)]);
    const items = await settled();
    // a 2ª tentativa encontra 404 (já concluído): incerto, nunca duplica
    expect(items[0]!.unconfirmed).toBe(true);
    expect(srv.count('POST', '/api/uploads')).toBe(1);
  });

  describe('tema no envio', () => {
    it('aplica o tema escolhido com um único PATCH depois do complete', async () => {
      const { q, srv, settled } = setup();
      q.add([fileOf('a.mp3', 8)], { topicId: 'T1' });
      const items = await settled();
      expect(srv.patches()).toHaveLength(1);
      expect(srv.patches()[0]).toMatchObject({ path: '/api/episodes/ep-up1', json: { topicId: 'T1' } });
      expect(items[0]).toMatchObject({ status: 'done', topicId: 'T1' });
      expect(items[0]!.topicWarning).toBeUndefined();
      expect((items[0]!.episode as { topicId?: string }).topicId).toBe('T1');
    });

    it('lotes com temas diferentes mantêm cada um o seu', async () => {
      const { q, srv, settled } = setup({ partSize: 4, gate: true });
      q.add([fileOf('a.mp3', 4)], { topicId: 'T1' });
      q.add([fileOf('b.mp3', 4)], { topicId: 'T2' });
      q.add([fileOf('c.mp3', 4)]);
      srv.release();
      await settled();
      expect(srv.patches().map((c) => [c.path, c.json])).toEqual([
        ['/api/episodes/ep-up1', { topicId: 'T1' }],
        ['/api/episodes/ep-up2', { topicId: 'T2' }],
      ]);
    });

    it('sem tema (undefined ou null): nenhum PATCH', async () => {
      const { q, srv, settled } = setup();
      q.add([fileOf('a.mp3', 4)]);
      q.add([fileOf('b.mp3', 4)], { topicId: null });
      await settled();
      expect(srv.patches()).toHaveLength(0);
    });

    it('wav (episódio em processing) também recebe o PATCH', async () => {
      const { q, srv, settled } = setup();
      q.add([fileOf('a.wav', 4)], { topicId: 'T1' });
      const items = await settled();
      expect(items[0]!.episode?.state).toBe('processing');
      expect(srv.patches()).toHaveLength(1);
      expect(items[0]!.topicWarning).toBeUndefined();
    });

    it.each([[500], ['network' as const], [409], [422]])(
      'PATCH falha (%s): item continua concluído com aviso e o próximo arquivo segue',
      async (failure) => {
        const { q, srv, settled } = setup({
          partSize: 4,
          failures: { 'PATCH /api/episodes/:id': [failure] },
        });
        q.add([fileOf('a.mp3', 4), fileOf('b.mp3', 4)], { topicId: 'T1' });
        const items = await settled();
        expect(items.map((i) => i.status)).toEqual(['done', 'done']);
        expect(items[0]!.topicWarning).toMatch(/não foi possível definir o tema/);
        expect(items[0]!.topicWarning).toMatch(/Aplicar tema/);
        expect(items[0]!.episode?.id).toBe('ep-up1');
        expect(items[1]!.topicWarning).toBeUndefined();
        expect(srv.patches()).toHaveLength(2);
      },
    );

    it('applyTopic reaplica, atualiza o episódio e limpa o aviso', async () => {
      const { q, srv, settled } = setup({
        partSize: 4,
        failures: { 'PATCH /api/episodes/:id': [500] },
      });
      q.add([fileOf('a.mp3', 4)], { topicId: 'T1' });
      const first = await settled();
      expect(first[0]!.topicWarning).toBeTruthy();
      await q.applyTopic(first[0]!.id);
      const [item] = q.getItems();
      expect(item!.topicWarning).toBeUndefined();
      expect((item!.episode as { topicId?: string }).topicId).toBe('T1');
      expect(srv.patches()).toHaveLength(2);
    });

    it('applyTopic que falha de novo mantém o aviso; sem pendência não faz nada', async () => {
      const { q, srv, settled } = setup({
        partSize: 4,
        failures: { 'PATCH /api/episodes/:id': [500, 500] },
      });
      q.add([fileOf('a.mp3', 4)], { topicId: 'T1' });
      const first = await settled();
      await q.applyTopic(first[0]!.id);
      expect(q.getItems()[0]!.topicWarning).toBeTruthy();
      await q.applyTopic(first[0]!.id); // agora funciona
      expect(q.getItems()[0]!.topicWarning).toBeUndefined();
      await q.applyTopic(first[0]!.id); // nada a aplicar
      expect(srv.patches()).toHaveLength(3);
    });

    it('item que termina em erro (incerto) nunca faz PATCH', async () => {
      const { q, srv, settled } = setup({
        partSize: 4,
        failures: { 'POST /api/uploads/:id/complete': ['lost-504'] },
      });
      q.add([fileOf('a.mp3', 8)], { topicId: 'T1' });
      const items = await settled();
      expect(items[0]).toMatchObject({ status: 'error', unconfirmed: true });
      expect(srv.patches()).toHaveLength(0);
    });
    it('PATCH pendente não atrasa o próximo arquivo; estourou o prazo vira aviso e applyTopic funciona', async () => {
      const { q, srv } = setup({ partSize: 4, hangPatch: true, topicPatchTimeoutMs: 60 });
      q.add([fileOf('a.mp3', 4), fileOf('b.mp3', 4)], { topicId: 'T1' });
      // b conclui o upload enquanto o PATCH de a ainda está pendente
      await new Promise<void>((resolve) => {
        const check = () => {
          const [, b] = q.getItems();
          if (b?.status === 'done') {
            off();
            resolve();
          }
        };
        const off = q.onChange(check);
        check();
      });
      const [a] = q.getItems();
      expect(a).toMatchObject({ status: 'done', applying: true });
      expect(a!.topicWarning).toBeUndefined();
      await new Promise((r) => setTimeout(r, 200));
      const [a2, b2] = q.getItems();
      expect(a2).toMatchObject({ applying: false });
      expect(a2!.topicWarning).toMatch(/Aplicar tema/);
      expect(b2!.topicWarning).toMatch(/Aplicar tema/);
      srv.releasePatches();
      await q.applyTopic(a2!.id);
      expect(q.getItems()[0]!.topicWarning).toBeUndefined();
      expect((q.getItems()[0]!.episode as { topicId?: string }).topicId).toBe('T1');
    });

    it('applying fica true durante o PATCH e applyTopic duplo envia um só', async () => {
      const { q, srv } = setup({ partSize: 4, failures: { 'PATCH /api/episodes/:id': [500] } });
      q.add([fileOf('a.mp3', 4)], { topicId: 'T1' });
      await new Promise((r) => setTimeout(r, 30));
      expect(q.getItems()[0]!.topicWarning).toBeTruthy();
      srv.hold(); // o próximo PATCH fica pendente
      const first = q.applyTopic(q.getItems()[0]!.id);
      expect(q.getItems()[0]!.applying).toBe(true);
      const second = q.applyTopic(q.getItems()[0]!.id);
      expect(srv.patches()).toHaveLength(2);
      srv.releasePatches();
      await Promise.all([first, second]);
      expect(srv.patches()).toHaveLength(2);
      expect(q.getItems()[0]).toMatchObject({ applying: false });
      expect(q.getItems()[0]!.topicWarning).toBeUndefined();
    });

    it('remover durante o PATCH é seguro', async () => {
      const { q, srv } = setup({ partSize: 4, hangPatch: true });
      q.add([fileOf('a.mp3', 4)], { topicId: 'T1' });
      await new Promise((r) => setTimeout(r, 30));
      const [a] = q.getItems();
      expect(a!.applying).toBe(true);
      q.remove(a!.id);
      srv.releasePatches();
      await new Promise((r) => setTimeout(r, 30));
      expect(q.getItems()).toEqual([]);
    });
  });
});

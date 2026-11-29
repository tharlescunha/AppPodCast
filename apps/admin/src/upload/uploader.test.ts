import { describe, expect, it, vi } from 'vitest';
import { UploadError, uploadFile } from './uploader';
import { bytes, createFakeServer, fileOf } from './fakeServer';

const noSleep = () => Promise.resolve();
const noop = () => {};

function run(file: File, srv: ReturnType<typeof createFakeServer>, extra: Record<string, unknown> = {}) {
  const progress: Array<[number, number]> = [];
  const p = uploadFile(
    file,
    { fetch: srv.fetch, sleep: noSleep },
    { onProgress: (s, t) => progress.push([s, t]), ...extra },
  );
  return { p, progress };
}

describe('uploadFile', () => {
  it('envia partes com número, tamanho e bytes corretos (resto na última)', async () => {
    const srv = createFakeServer({ partSize: 4 });
    const ep = await run(fileOf('a.mp3', 10), srv).p;
    expect(ep.id).toMatch(/^ep-/);
    const all = bytes(10);
    const expected: Array<[number, number, number]> = [
      [0, 0, 4],
      [1, 4, 8],
      [2, 8, 10],
    ];
    for (const [n, s, e] of expected) {
      const puts = srv.puts(n);
      expect(puts).toHaveLength(1);
      expect(Array.from(puts[0]!.body!)).toEqual(Array.from(all.slice(s, e)));
    }
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    expect(srv.calls[0]!.json).toEqual({ filename: 'a.mp3', size: 10 });
  });

  it('múltiplo exato do tamanho da parte: sem parte extra', async () => {
    const srv = createFakeServer({ partSize: 4 });
    await run(fileOf('a.mp3', 8), srv).p;
    expect(srv.puts()).toHaveLength(2);
    expect(srv.puts(1)[0]!.body!.length).toBe(4);
  });

  it('não envia título por padrão; envia quando informado', async () => {
    const a = createFakeServer();
    await run(fileOf('x.mp3', 4), a).p;
    expect(a.calls.find((c) => c.path.endsWith('/complete'))!.json).toEqual({});
    const b = createFakeServer();
    await run(fileOf('x.mp3', 4), b, { title: 'Meu título' }).p;
    expect(b.calls.find((c) => c.path.endsWith('/complete'))!.json).toEqual({ title: 'Meu título' });
  });

  it('parte que falha 2x e depois passa: concluído, enviada exatamente 3 vezes', async () => {
    const srv = createFakeServer({
      partSize: 4,
      failures: { 'PUT /api/uploads/:id/parts/1': [500, 'network'] },
    });
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    const ep = await uploadFile(fileOf('a.mp3', 12), { fetch: srv.fetch, sleep }, { onProgress: noop });
    expect(ep.id).toBeTruthy();
    expect(srv.puts(1)).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([500, 1500]);
  });

  it('3 falhas seguidas: rejeita com UploadError (3 tentativas)', async () => {
    const srv = createFakeServer({
      partSize: 4,
      failures: { 'PUT /api/uploads/:id/parts/0': [500, 500, 500, 500] },
    });
    await expect(run(fileOf('a.mp3', 4), srv).p).rejects.toBeInstanceOf(UploadError);
    expect(srv.puts(0)).toHaveLength(3);
  });

  it('GET informa parte 0 já recebida: só envia 1 e 2', async () => {
    const srv = createFakeServer({ partSize: 4, initialReceived: [0] });
    const file = fileOf('a.mp3', 10);
    // o servidor falso só conclui com todas as partes: simula a parte 0 enviada antes
    const real = srv.fetch;
    const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
      const r = real(input, init);
      if (init?.method === 'POST' && String(input) === '/api/uploads') {
        return r.then((res) => {
          srv.uploads.get('up1')!.parts.set(0, bytes(10).slice(0, 4));
          return res;
        });
      }
      return r;
    }) as typeof fetch;
    await uploadFile(file, { fetch: wrapped, sleep: noSleep }, { onProgress: noop });
    expect(srv.puts(0)).toHaveLength(0);
    expect(srv.puts(1)).toHaveLength(1);
    expect(srv.puts(2)).toHaveLength(1);
  });

  it('4xx permanente: rejeita sem retentar; 408 e 429 retentam', async () => {
    const srv = createFakeServer({
      partSize: 4,
      failures: { 'PUT /api/uploads/:id/parts/0': [422] },
    });
    await expect(run(fileOf('a.mp3', 4), srv).p).rejects.toBeInstanceOf(UploadError);
    expect(srv.puts(0)).toHaveLength(1);

    for (const status of [408, 429]) {
      const s2 = createFakeServer({
        partSize: 4,
        failures: { 'PUT /api/uploads/:id/parts/0': [status] },
      });
      await run(fileOf('a.mp3', 4), s2).p;
      expect(s2.puts(0)).toHaveLength(2);
    }
  });

  it('arquivo de 0 bytes é recusado antes de qualquer requisição, em português', async () => {
    const srv = createFakeServer();
    const err = await run(fileOf('vazio.mp3', 0), srv).p.catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toBe('O arquivo está vazio.');
    expect(srv.calls).toHaveLength(0);
  });

  it('extensão não suportada é recusada localmente', async () => {
    const srv = createFakeServer();
    const err = await run(fileOf('foto.png', 10), srv).p.catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toMatch(/Formato não suportado/);
    expect(srv.calls).toHaveLength(0);
  });

  it('arquivo acima de 2 GiB é recusado localmente', async () => {
    const srv = createFakeServer();
    const big = { name: 'a.mp3', size: 2 * 1024 ** 3 + 1, slice: () => new Blob() } as unknown as File;
    const err = await run(big, srv).p.catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toMatch(/2 GiB/);
    expect(srv.calls).toHaveLength(0);
  });

  it('415 no init vira UploadError com o status', async () => {
    const srv = createFakeServer({ failures: { 'POST /api/uploads': [415] } });
    const err = await run(fileOf('a.mp3', 4), srv).p.catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.status).toBe(415);
  });

  it('onProgress termina no total e nunca decresce', async () => {
    const srv = createFakeServer({ partSize: 4 });
    const { p, progress } = run(fileOf('a.mp3', 10), srv);
    await p;
    expect(progress.at(-1)).toEqual([10, 10]);
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i]![0]).toBeGreaterThanOrEqual(progress[i - 1]![0]);
    }
    expect(progress.every(([, t]) => t === 10)).toBe(true);
  });

  it('envia no máximo 2 partes em paralelo', async () => {
    const srv = createFakeServer({ partSize: 4, gate: true });
    const { p } = run(fileOf('a.mp3', 20), srv);
    await vi.waitFor(() => expect(srv.puts().length).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(srv.puts().length).toBe(2);
    srv.release();
    await p;
    expect(srv.maxInFlight).toBe(2);
    expect(srv.puts()).toHaveLength(5);
  });

  it('abortar no meio: rejeita com AbortError, chama DELETE e não envia mais partes', async () => {
    const srv = createFakeServer({ partSize: 4, gate: true });
    const ac = new AbortController();
    const { p } = run(fileOf('a.mp3', 20), srv, { signal: ac.signal });
    const assertion = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(srv.puts().length).toBe(2));
    ac.abort();
    await assertion;
    srv.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(srv.puts().length).toBe(2);
    expect(srv.count('DELETE', '/api/uploads/up1')).toBe(1);
    expect(srv.calls.some((c) => c.path.endsWith('/complete'))).toBe(false);
  });

  it('já abortado: não faz requisição', async () => {
    const srv = createFakeServer();
    const ac = new AbortController();
    ac.abort();
    await expect(run(fileOf('a.mp3', 4), srv, { signal: ac.signal }).p).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(srv.calls).toHaveLength(0);
  });

  it('retomada: reutiliza o uploadId e não reenvia partes já recebidas', async () => {
    const srv = createFakeServer({ partSize: 4, failures: { 'POST /api/uploads/:id/complete': [500] } });
    const sessions: Array<{ uploadId: string; partSize: number }> = [];
    const file = fileOf('a.mp3', 10);
    const deps = { fetch: srv.fetch, sleep: noSleep };
    await expect(
      uploadFile(file, deps, { onProgress: noop, onSession: (s) => sessions.push(s) }),
    ).rejects.toBeInstanceOf(UploadError);
    expect(sessions[0]).toEqual({ uploadId: 'up1', partSize: 4 });
    expect(sessions.at(-1)).toMatchObject({ uploadId: 'up1', completeAmbiguous: true }); // 500 é ambíguo
    const putsBefore = srv.puts().length;
    const ep = await uploadFile(file, deps, { onProgress: noop, resume: sessions.at(-1) });
    expect(ep.id).toBe('ep-up1');
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    expect(srv.puts().length).toBe(putsBefore);
  });

  it('retomada com upload inexistente (404): começa um novo', async () => {
    const srv = createFakeServer({ partSize: 4 });
    const sessions: Array<{ uploadId: string; partSize: number }> = [];
    const ep = await uploadFile(
      fileOf('a.mp3', 8),
      { fetch: srv.fetch, sleep: noSleep },
      { onProgress: noop, resume: { uploadId: 'sumiu', partSize: 4 }, onSession: (s) => sessions.push(s) },
    );
    expect(srv.count('GET', '/api/uploads/sumiu')).toBe(1);
    expect(srv.count('POST', '/api/uploads')).toBe(1);
    expect(sessions[0]!.uploadId).toBe('up1');
    expect(ep.id).toBe('ep-up1');
  });

  describe('troca de áudio de um episódio existente', () => {
    const deps = (srv: ReturnType<typeof createFakeServer>) => ({ fetch: srv.fetch, sleep: noSleep });
    const completeJson = (srv: ReturnType<typeof createFakeServer>) =>
      srv.calls.find((c) => c.path.endsWith('/complete'))!.json;

    it('o complete leva replaceEpisodeId e resetProgress (e não leva o título)', async () => {
      const srv = createFakeServer({ partSize: 4 });
      await uploadFile(fileOf('novo.mp3', 8), deps(srv), {
        onProgress: noop,
        title: 'ignorado',
        replace: { episodeId: 'ep-9', resetProgress: true },
      });
      expect(completeJson(srv)).toEqual({ replaceEpisodeId: 'ep-9', resetProgress: true });
      const keep = createFakeServer({ partSize: 4 });
      await uploadFile(fileOf('novo.mp3', 4), deps(keep), {
        onProgress: noop,
        replace: { episodeId: 'ep-9', resetProgress: false },
      });
      expect(completeJson(keep)).toEqual({ replaceEpisodeId: 'ep-9', resetProgress: false });
    });

    it('onCompleting dispara depois das partes e antes de cada complete', async () => {
      const srv = createFakeServer({ partSize: 4, failures: { 'POST /api/uploads/:id/complete': [503] } });
      const events: string[] = [];
      const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (init?.method === 'PUT') events.push('put');
        if (u.endsWith('/complete')) events.push('complete');
        return srv.fetch(input, init);
      }) as typeof fetch;
      await uploadFile(fileOf('novo.mp3', 8), { fetch: wrapped, sleep: noSleep }, {
        onProgress: noop,
        replace: { episodeId: 'ep-9', resetProgress: false },
        onCompleting: () => events.push('completing'),
      });
      expect(events).toEqual(['put', 'put', 'completing', 'complete', 'completing', 'complete']);
    });

    it('sem a opção replace o complete continua igual ao de antes', async () => {
      const srv = createFakeServer({ partSize: 4 });
      await uploadFile(fileOf('novo.mp3', 4), deps(srv), { onProgress: noop });
      expect(completeJson(srv)).toEqual({});
    });

    it('409 episode_busy: não reenvia partes, mostra a mensagem do servidor e libera o upload', async () => {
      const srv = createFakeServer({
        partSize: 4,
        failures: {
          'POST /api/uploads/:id/complete': [
            { status: 409, error: 'episode_busy', message: 'O episódio está em conversão.' },
          ],
        },
      });
      const err = await uploadFile(fileOf('novo.mp3', 8), deps(srv), {
        onProgress: noop,
        replace: { episodeId: 'ep-9', resetProgress: false },
      }).catch((e) => e);
      expect(err).toBeInstanceOf(UploadError);
      expect(err.status).toBe(409);
      expect(err.unconfirmed).toBe(false);
      expect(err.message).toBe('O episódio está em conversão.');
      expect(srv.count('POST', '/api/uploads/up1/complete')).toBe(1);
      expect(srv.puts()).toHaveLength(2);
      expect(srv.count('DELETE', '/api/uploads/up1')).toBe(1);
    });

    it('404 episode_not_found: erro direto, sem "não confirmado"', async () => {
      const srv = createFakeServer({
        partSize: 4,
        failures: {
          'POST /api/uploads/:id/complete': [
            { status: 404, error: 'episode_not_found', message: 'O episódio não existe mais.' },
          ],
        },
      });
      const err = await uploadFile(fileOf('novo.mp3', 4), deps(srv), {
        onProgress: noop,
        replace: { episodeId: 'ep-9', resetProgress: false },
      }).catch((e) => e);
      expect(err.status).toBe(404);
      expect(err.unconfirmed).toBe(false);
      expect(err.message).toBe('O episódio não existe mais.');
    });

    it('resposta perdida: "não confirmado" com a mensagem de conferir o episódio', async () => {
      const srv = createFakeServer({
        partSize: 4,
        failures: { 'POST /api/uploads/:id/complete': ['lost-504'] },
      });
      const err = await uploadFile(fileOf('novo.mp3', 8), deps(srv), {
        onProgress: noop,
        replace: { episodeId: 'ep-9', resetProgress: false },
      }).catch((e) => e);
      expect(err.unconfirmed).toBe(true);
      expect(err.message).toMatch(/Confira o episódio/);
      expect(err.message).not.toMatch(/lista de episódios/);
    });
  });

  describe('conclusão com resposta perdida', () => {
    const deps = (srv: ReturnType<typeof createFakeServer>) => ({ fetch: srv.fetch, sleep: noSleep });

    it('complete perde a resposta (504) e a retentativa dá 404: não duplica, erro "não confirmado"', async () => {
      const srv = createFakeServer({
        partSize: 4,
        failures: { 'POST /api/uploads/:id/complete': ['lost-504'] },
      });
      const sessions: Array<{ uploadId: string; completeAmbiguous?: boolean }> = [];
      const err = await uploadFile(fileOf('a.mp3', 8), deps(srv), {
        onProgress: noop,
        onSession: (s) => sessions.push(s),
      }).catch((e) => e);
      expect(err).toBeInstanceOf(UploadError);
      expect(err.unconfirmed).toBe(true);
      expect(err.message).toMatch(/Confira a lista de episódios/);
      expect(srv.count('POST', '/api/uploads')).toBe(1);
      expect(sessions.at(-1)).toMatchObject({ uploadId: 'up1', completeAmbiguous: true });

      // retomada com a sessão marcada: GET 404 -> não começa outro upload
      const again = await uploadFile(fileOf('a.mp3', 8), deps(srv), {
        onProgress: noop,
        resume: sessions.at(-1) as { uploadId: string; partSize: number },
      }).catch((e) => e);
      expect(again.unconfirmed).toBe(true);
      expect(srv.count('POST', '/api/uploads')).toBe(1);
      expect(srv.puts()).toHaveLength(2);
    });

    it('erro de rede no complete e sucesso na retentativa interna: um único episódio', async () => {
      const srv = createFakeServer({
        partSize: 4,
        failures: { 'POST /api/uploads/:id/complete': ['network', 503] },
      });
      const sleep = vi.fn((_ms: number) => Promise.resolve());
      const ep = await uploadFile(fileOf('a.mp3', 8), { fetch: srv.fetch, sleep }, { onProgress: noop });
      expect(ep.id).toBe('ep-up1');
      expect(srv.count('POST', '/api/uploads/up1/complete')).toBe(3);
      expect(srv.count('POST', '/api/uploads')).toBe(1);
      expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 3000]);
    });

    it('complete 409: reenvia as partes que faltam e conclui', async () => {
      const srv = createFakeServer({ partSize: 4 });
      const real = srv.fetch;
      let dropped = false;
      const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (!dropped && String(input).endsWith('/complete')) {
          dropped = true;
          srv.uploads.get('up1')!.parts.delete(1); // o servidor perdeu a parte 1
        }
        return real(input, init);
      }) as typeof fetch;
      const ep = await uploadFile(fileOf('a.mp3', 10), { fetch: wrapped, sleep: noSleep }, { onProgress: noop });
      expect(ep.id).toBe('ep-up1');
      expect(srv.puts(1)).toHaveLength(2);
      expect(srv.puts(0)).toHaveLength(1);
      expect(srv.count('POST', '/api/uploads')).toBe(1);
    });

    it('complete 422: sem retentativa, mostra o motivo do servidor', async () => {
      const srv = createFakeServer({ partSize: 4, failures: { 'POST /api/uploads/:id/complete': [422] } });
      const err = await run(fileOf('a.mp3', 4), srv).p.catch((e) => e);
      expect(err.status).toBe(422);
      expect(err.unconfirmed).toBe(false);
      expect(srv.count('POST', '/api/uploads/up1/complete')).toBe(1);
    });
  });
});

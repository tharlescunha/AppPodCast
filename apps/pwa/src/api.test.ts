import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  audioUrl,
  getAllProgress,
  getEpisode,
  home,
  listEpisodes,
  listTopics,
  login,
  logout,
  markHeard,
  markUnheard,
  me,
  progressApi,
  putProgress,
  setFavorite,
  setUnauthorizedHandler,
} from './api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api do PWA', () => {
  const fetchMock = vi.fn();
  const onUnauthorized = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    onUnauthorized.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setUnauthorizedHandler(onUnauthorized);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe('401', () => {
    it('em chamada comum leva ao login', async () => {
      fetchMock.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }));
      await expect(home()).rejects.toBeInstanceOf(ApiError);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
    it('vale para listas, episódio e temas', async () => {
      fetchMock.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }));
      await expect(listEpisodes({})).rejects.toMatchObject({ status: 401 });
      await expect(getEpisode('x')).rejects.toMatchObject({ status: 401 });
      await expect(listTopics()).rejects.toMatchObject({ status: 401 });
      expect(onUnauthorized).toHaveBeenCalledTimes(3);
    });
    it('login com senha errada não redireciona', async () => {
      fetchMock.mockResolvedValue(jsonResponse(401, { error: 'invalid_credentials' }));
      await expect(login('a', 'b')).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' });
      expect(onUnauthorized).not.toHaveBeenCalled();
    });
    it('sonda me() não redireciona', async () => {
      fetchMock.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }));
      await expect(me()).rejects.toMatchObject({ status: 401 });
      expect(onUnauthorized).not.toHaveBeenCalled();
    });
    it('429 do login chega como ApiError 429', async () => {
      fetchMock.mockResolvedValue(jsonResponse(429, { error: 'too_many_attempts' }));
      await expect(login('a', 'b')).rejects.toMatchObject({ status: 429 });
      expect(onUnauthorized).not.toHaveBeenCalled();
    });
  });

  describe('setFavorite', () => {
    it('PATCH com JSON só com favorite', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { id: 'a b', favorite: true }));
      expect(await setFavorite('a b', true)).toEqual({ id: 'a b', favorite: true });
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe('/api/episodes/a%20b');
      expect(init.method).toBe('PATCH');
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(JSON.parse(init.body)).toEqual({ favorite: true });
    });
    it('erro do servidor vira ApiError', async () => {
      fetchMock.mockResolvedValue(jsonResponse(404, { error: 'not_found' }));
      await expect(setFavorite('x', false)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('listEpisodes', () => {
    async function urlFor(params: Parameters<typeof listEpisodes>[0]): Promise<string> {
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(jsonResponse(200, { items: [] }));
      await listEpisodes(params);
      return fetchMock.mock.calls[0]![0] as string;
    }

    it('sem filtros: URL pura, nunca includeDrafts', async () => {
      expect(await urlFor({})).toBe('/api/episodes');
    });
    it('omite indefinidos e texto vazio/espaços', async () => {
      expect(await urlFor({ status: undefined, topicId: undefined, q: '   ' })).toBe('/api/episodes');
    });
    it('status, tema e busca com acento escapado', async () => {
      expect(await urlFor({ status: 'unheard', q: 'café' })).toBe(
        '/api/episodes?status=unheard&q=caf%C3%A9',
      );
      expect(await urlFor({ status: 'inprogress', topicId: 'none' })).toBe(
        '/api/episodes?status=inprogress&topicId=none',
      );
      expect(await urlFor({ topicId: 'abc-123', q: '  física quântica ' })).toBe(
        '/api/episodes?topicId=abc-123&q=f%C3%ADsica+qu%C3%A2ntica',
      );
    });
    it('favorite=true combina com os outros filtros; false/omitido não envia nada', async () => {
      expect(await urlFor({ favorite: true })).toBe('/api/episodes?favorite=true');
      expect(await urlFor({ favorite: true, status: 'unheard', q: 'x' })).toBe(
        '/api/episodes?status=unheard&favorite=true&q=x',
      );
      expect(await urlFor({ favorite: false })).toBe('/api/episodes');
    });
    it('caracteres especiais da busca são escapados', async () => {
      expect(await urlFor({ q: 'a&b=c#d%' })).toBe('/api/episodes?q=a%26b%3Dc%23d%25');
    });
    it('jamais envia includeDrafts, em nenhuma combinação', async () => {
      const combos = [
        {},
        { status: 'heard' as const },
        { topicId: 'none', q: 'includeDrafts' },
        { status: 'unheard' as const, topicId: 'x', q: 'ç' },
      ];
      for (const c of combos) {
        const u = await urlFor(c);
        expect(u).not.toMatch(/includeDrafts=/);
      }
    });
    it('devolve os itens e usa cookies same-origin', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { items: [{ id: '1' }] }));
      expect(await listEpisodes({})).toEqual([{ id: '1' }]);
      expect(fetchMock.mock.calls[0]![1].credentials).toBe('same-origin');
    });
  });

  it('listTopics e home nunca enviam includeDrafts', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, []));
    await listTopics();
    fetchMock.mockResolvedValue(jsonResponse(200, { continueListening: [], newest: [], topics: [] }));
    await home();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/topics');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/home');
  });

  it('getEpisode codifica o id', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: 'a/b' }));
    await getEpisode('a/b');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/episodes/a%2Fb');
  });

  it('markUnheard chama POST /api/progress/<id>/reset', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { episodeId: 'e1' }));
    await markUnheard('e1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/progress/e1/reset');
    expect(init.method).toBe('POST');
  });

  it('markHeard chama POST /api/progress/<id>/complete', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { episodeId: 'e1' }));
    await markHeard('e1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/progress/e1/complete');
    expect(init.method).toBe('POST');
  });

  it('putProgress faz PUT /api/progress/<id> com o corpo JSON', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { episodeId: 'e 1' }));
    await putProgress('e 1', { positionSeconds: 12.5, clientUpdatedAt: 1700000000000 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/progress/e%201');
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ positionSeconds: 12.5, clientUpdatedAt: 1700000000000 });
  });

  it('getAllProgress faz GET /api/progress e devolve a lista', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, [{ episodeId: 'a' }]));
    expect(await getAllProgress()).toEqual([{ episodeId: 'a' }]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/progress');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('progressApi.complete/reset usam os endpoints POST de ouvido/não ouvido', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { episodeId: 'e1' }));
    await progressApi.complete('e1');
    await progressApi.reset('e1');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/progress/e1/complete');
    expect(fetchMock.mock.calls[0]![1].method).toBe('POST');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/progress/e1/reset');
    expect(fetchMock.mock.calls[1]![1].method).toBe('POST');
  });

  it('login envia JSON e logout faz POST', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { username: 'u' }));
    await login('u', 'p');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ username: 'u', password: 'p' });
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));
    await logout();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/auth/logout');
    expect(fetchMock.mock.calls[1]![1].method).toBe('POST');
  });

  it('ApiError carrega status e code; corpo vazio vira mensagem genérica', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    const err = await home().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, code: 'error', message: 'Erro 500' });
  });
});

describe('audioUrl', () => {
  it('monta /api/episodes/<id>/audio?v=<audioVersion> (a URL que o SW usa para os downloads)', () => {
    expect(audioUrl({ id: 'abc-123', audioVersion: 'v9' })).toBe('/api/episodes/abc-123/audio?v=v9');
  });
});

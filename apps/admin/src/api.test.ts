import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, listEpisodes, login, reorderTopics, setUnauthorizedHandler } from './api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api', () => {
  const fetchMock = vi.fn();
  const onUnauthorized = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    onUnauthorized.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setUnauthorizedHandler(onUnauthorized);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('401 em chamada comum redireciona para o login', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }));
    await expect(listEpisodes({})).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('401 da própria chamada de login não redireciona', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: 'invalid_credentials' }));
    await expect(login('a', 'b')).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('reorderTopics envia POST /api/topics/reorder com topicIds', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));
    await reorderTopics(['a', 'b']);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/topics/reorder');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ topicIds: ['a', 'b'] });
  });

  it('listEpisodes monta a query com escape e omite indefinidos', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [] }));
    const items = await listEpisodes({ status: 'unheard', q: 'café', topicId: undefined });
    expect(items).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/episodes?status=unheard&q=caf%C3%A9&includeDrafts=true');
    expect(init.credentials).toBe('same-origin');
  });

  it('ApiError carrega status, code e details (422)', async () => {
    const details = { formErrors: [], fieldErrors: { title: ['Obrigatório'] } };
    fetchMock.mockResolvedValue(jsonResponse(422, { error: 'validation_error', details }));
    const err = await listEpisodes({}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(422);
    expect((err as ApiError).details).toEqual(details);
    expect((err as ApiError).fieldErrors()).toEqual({ title: 'Obrigatório' });
  });

  it('traduz mensagens de validação em inglês para pt-BR', () => {
    const err = new ApiError(422, 'validation_error', 'x', {
      fieldErrors: {
        name: ['String must contain at most 100 character(s)'],
        title: ['String must contain at least 1 character(s)'],
        topicId: ['Required'],
      },
    });
    expect(err.fieldErrors()).toEqual({
      name: 'Máximo de 100 caracteres',
      title: 'Obrigatório',
      topicId: 'Obrigatório',
    });
  });
});

import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  AutoDownloader,
  PAUSE_BETWEEN_MS,
  THROTTLE_MS,
  reasonLabel,
  runAutoDownload,
  type AutoDownloadDeps,
  type DownloadOutcome,
  type EpState,
} from './autoDownload';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const ep = (id: string, topicId: string | null, order: number, extra: Partial<EpisodeDTO> = {}): EpisodeDTO =>
  ({
    id,
    title: `Ep ${id}`,
    topicId,
    order,
    state: 'published',
    audioVersion: 'v1',
    sizeBytes: 10 * MB,
    ...extra,
  }) as unknown as EpisodeDTO;

interface Env {
  deps: AutoDownloadDeps;
  calls: string[];
  sleeps: number[];
  asks: number;
  dismissed: Set<string>;
  enabled: Set<string>;
  have: Map<string, string>;
  state: {
    online: boolean;
    conn: { type?: string; saveData?: boolean } | null;
    limit: number | null;
    usedBase: number;
    answer: boolean;
    lists: Record<string, EpisodeDTO[]>;
    listErr: Set<string>;
    outcome: (e: EpisodeDTO) => DownloadOutcome | Promise<DownloadOutcome>;
    changed: Array<() => void>;
    quotaFree?: { quota: number; originUsage: number };
  };
  cancelled: string[];
}

function makeEnv(lists: Record<string, EpisodeDTO[]>, enabledTopics = Object.keys(lists)): Env {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const cancelled: string[] = [];
  const dismissed = new Set<string>();
  const enabled = new Set(enabledTopics);
  const have = new Map<string, string>();
  const st: Env['state'] = {
    online: true,
    conn: { type: 'wifi' },
    limit: 2 * GB,
    usedBase: 0,
    answer: true,
    lists,
    listErr: new Set(),
    outcome: () => ({ ok: true }),
    changed: [],
  };
  const env = { calls, sleeps, asks: 0, dismissed, enabled, have, state: st, cancelled } as unknown as Env;
  env.deps = {
    isOnline: () => st.online,
    connection: () => st.conn,
    enabledTopics: () => [...enabled],
    isEnabled: (t) => enabled.has(t),
    subscribe: (fn) => {
      st.changed.push(fn);
      return () => void (st.changed = st.changed.filter((f) => f !== fn));
    },
    listEpisodes: async (t) => {
      if (st.listErr.has(t)) throw new Error('rede');
      return st.lists[t] ?? [];
    },
    refresh: async () => undefined,
    stateOf: (e): EpState => {
      const v = have.get(e.id);
      return v === undefined ? 'none' : v === e.audioVersion ? 'done' : 'stale';
    },
    download: async (e) => {
      calls.push(e.id);
      const out = await st.outcome(e);
      if (out.ok) have.set(e.id, e.audioVersion);
      return out;
    },
    cancel: (id) => void cancelled.push(id),
    usage: async () => ({
      bytes: st.usedBase + [...have.keys()].length * 10 * MB,
      ...(st.quotaFree ?? {}),
    }),
    limitBytes: () => st.limit,
    isDismissed: (id) => dismissed.has(id),
    dismiss: (id) => void dismissed.add(id),
    ask: async () => {
      env.asks++;
      return st.answer;
    },
    sleep: async (ms) => void sleeps.push(ms),
    log: () => undefined,
    onCurrent: () => undefined,
    session: {},
  };
  return env;
}

describe('runAutoDownload: seleção', () => {
  it('baixa só os que faltam, um por vez, na ordem do tema', async () => {
    const env = makeEnv({ t1: [ep('c', 't1', 3), ep('a', 't1', 1), ep('b', 't1', 2)] });
    env.have.set('b', 'v1');
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a', 'c']);
    expect(r).toMatchObject({ reason: null, downloaded: ['a', 'c'], failed: [] });
  });

  it('só percorre temas marcados, na ordem em que foram marcados', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1)], t2: [ep('b', 't2', 1)], none: [ep('n', null, 1)] }, ['none', 't1']);
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['n', 'a']);
  });

  it('atualiza (silenciosamente) o que está baixado numa versão antiga, mas não rebaixa o que o sistema removeu', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1, { audioVersion: 'v2' }), ep('b', 't', 2), ep('c', 't', 3)] });
    env.have.set('a', 'v1'); // stale
    env.deps.stateOf = (e) => (e.id === 'a' ? 'stale' : e.id === 'b' ? 'missing' : 'none');
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a', 'c']);
  });

  it('ignora o que o usuário já está baixando e o que não está publicado', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2, { state: 'draft' }), ep('c', 't', 3)] });
    env.deps.stateOf = (e) => (e.id === 'a' ? 'busy' : 'none');
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['c']);
  });

  it('é idempotente: a segunda execução não baixa nada', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    await runAutoDownload(env.deps);
    env.calls.length = 0;
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual([]);
    expect(r).toMatchObject({ reason: null, downloaded: [], failed: [] });
  });

  it('tema vazio: nada acontece, sem erro', async () => {
    const env = makeEnv({ t: [] });
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual([]);
    expect(r.reason).toBeNull();
  });

  it('erro ao listar um tema: nada baixado dele, nada apagado, os outros temas seguem', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1)], t2: [ep('b', 't2', 1)] });
    env.state.listErr.add('t1');
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['b']);
    expect(r.downloaded).toEqual(['b']);
  });

  it('erro de lista em todos os temas: reason erro-lista, nada baixado', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1)] });
    env.state.listErr.add('t1');
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual([]);
    expect(r.reason).toBe('erro-lista');
  });

  it('nenhum tema marcado: desligado', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] }, []);
    const r = await runAutoDownload(env.deps);
    expect(r.reason).toBe('desligado');
    expect(env.calls).toEqual([]);
  });

  it('pausa de pelo menos 500 ms entre episódios (e nenhuma antes do primeiro nem depois do último)', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2), ep('c', 't', 3)] });
    await runAutoDownload(env.deps);
    expect(env.sleeps).toEqual([PAUSE_BETWEEN_MS, PAUSE_BETWEEN_MS]);
    expect(PAUSE_BETWEEN_MS).toBeGreaterThanOrEqual(500);
  });
});

describe('runAutoDownload: offline e conexão', () => {
  it('offline: não faz nada e não consulta a rede', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.online = false;
    const list = vi.spyOn(env.deps, 'listEpisodes');
    const r = await runAutoDownload(env.deps);
    expect(r).toMatchObject({ reason: 'offline', started: false });
    expect(list).not.toHaveBeenCalled();
    expect(env.calls).toEqual([]);
  });

  it('conexão celular: não baixa, nem consulta a lista', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = { type: 'cellular' };
    const list = vi.spyOn(env.deps, 'listEpisodes');
    const r = await runAutoDownload(env.deps);
    expect(r.reason).toBe('cellular');
    expect(list).not.toHaveBeenCalled();
    expect(env.calls).toEqual([]);
    expect(env.asks).toBe(0);
  });

  it('economia de dados (saveData): não baixa', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = { type: 'wifi', saveData: true };
    expect((await runAutoDownload(env.deps)).reason).toBe('cellular');
    expect(env.calls).toEqual([]);
  });

  it('API de conexão presente sem type (e sem saveData): segue como Wi-Fi', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = {};
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    expect(env.asks).toBe(0);
  });

  it('a conexão virou celular no meio: para antes do próximo episódio', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.state.outcome = () => {
      env.state.conn = { type: 'cellular' };
      return { ok: true };
    };
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    expect(r).toMatchObject({ reason: 'cellular', downloaded: ['a'] });
  });

  it('sem API de conexão (iOS): pergunta UMA vez, e só quando há algo para baixar', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.state.conn = null;
    await runAutoDownload(env.deps);
    expect(env.asks).toBe(1);
    expect(env.calls).toEqual(['a', 'b']);
    // segunda execução na mesma sessão: não pergunta de novo
    env.state.lists.t = [ep('a', 't', 1), ep('b', 't', 2), ep('c', 't', 3)];
    await runAutoDownload(env.deps);
    expect(env.asks).toBe(1);
    expect(env.calls).toEqual(['a', 'b', 'c']);
  });

  it('sem API de conexão e nada para baixar: não pergunta', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = null;
    env.have.set('a', 'v1');
    await runAutoDownload(env.deps);
    expect(env.asks).toBe(0);
  });

  it('sem API de conexão e resposta "não": pula com sem-wifi-detectado e lembra a resposta na sessão', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = null;
    env.state.answer = false;
    const r = await runAutoDownload(env.deps);
    expect(r.reason).toBe('sem-wifi-detectado');
    expect(env.calls).toEqual([]);
    await runAutoDownload(env.deps);
    expect(env.asks).toBe(1);
    expect(env.calls).toEqual([]);
  });

  it('ask que lança conta como "não"', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = null;
    env.deps.ask = async () => {
      throw new Error('x');
    };
    expect((await runAutoDownload(env.deps)).reason).toBe('sem-wifi-detectado');
  });
});

describe('runAutoDownload: limite de espaço', () => {
  it('uso + próximo episódio acima do limite: para com reason limite', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2), ep('c', 't', 3)] });
    env.state.limit = 1 * GB;
    env.state.usedBase = 1 * GB - 15 * MB; // cabe 1 de 10 MB, o segundo estoura
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    expect(r).toMatchObject({ reason: 'limite', downloaded: ['a'] });
  });

  it('exatamente no limite ainda baixa; sem limite nunca para', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.limit = 1 * GB;
    env.state.usedBase = 1 * GB - 10 * MB;
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    const env2 = makeEnv({ t: [ep('a', 't', 1)] });
    env2.state.limit = null;
    env2.state.usedBase = 500 * GB;
    await runAutoDownload(env2.deps);
    expect(env2.calls).toEqual(['a']);
  });

  it('pouco espaço livre no aparelho (cota do navegador): sem-espaco antes de tentar', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.quotaFree = { quota: 100 * MB, originUsage: 90 * MB }; // 10 MB livres < 10 MB + margem
    const r = await runAutoDownload(env.deps);
    expect(r.reason).toBe('sem-espaco');
    expect(env.calls).toEqual([]);
  });

  it('limite é checado antes de perguntar sobre dados móveis', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.conn = null;
    env.state.limit = 1 * GB;
    env.state.usedBase = 1 * GB;
    expect((await runAutoDownload(env.deps)).reason).toBe('limite');
    expect(env.asks).toBe(0);
  });
});

describe('runAutoDownload: tombstones', () => {
  it('não baixa o que o usuário removeu à mão', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.dismissed.add('a');
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['b']);
  });

  it('cancelar um download automático à mão vira tombstone (não reinsiste)', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.state.outcome = (e) => (e.id === 'a' ? { ok: false, aborted: true } : { ok: true });
    const r = await runAutoDownload(env.deps);
    expect(env.dismissed.has('a')).toBe(true);
    expect(env.calls).toEqual(['a', 'b']);
    expect(r.downloaded).toEqual(['b']);
    env.calls.length = 0;
    await runAutoDownload(env.deps);
    expect(env.calls).toEqual([]);
  });
});

describe('runAutoDownload: falhas', () => {
  it('a falha de um episódio não bloqueia os outros', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2), ep('c', 't', 3)] });
    env.state.outcome = (e) => (e.id === 'b' ? { ok: false } : { ok: true });
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a', 'b', 'c']);
    expect(r).toMatchObject({ reason: null, downloaded: ['a', 'c'], failed: ['b'] });
  });

  it('download que lança também não bloqueia', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.state.outcome = (e) => {
      if (e.id === 'a') throw new Error('boom');
      return { ok: true };
    };
    const r = await runAutoDownload(env.deps);
    expect(r).toMatchObject({ downloaded: ['b'], failed: ['a'] });
  });

  it('cota estourada para a execução com sem-espaco', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1), ep('b', 't1', 2)], t2: [ep('c', 't2', 1)] });
    env.state.outcome = (e) => (e.id === 'a' ? { ok: false, quota: true } : { ok: true });
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    expect(r).toMatchObject({ reason: 'sem-espaco', failed: ['a'] });
  });

  it('ficou offline no meio: para sem consumir os demais', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1), ep('b', 't', 2)] });
    env.state.outcome = () => {
      env.state.online = false;
      return { ok: true };
    };
    const r = await runAutoDownload(env.deps);
    expect(env.calls).toEqual(['a']);
    expect(r.reason).toBe('offline');
  });
});

describe('runAutoDownload: desligar no meio', () => {
  it('desligar o tema durante o download cancela o item e pula o resto do tema', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1), ep('b', 't1', 2)], t2: [ep('c', 't2', 1)] });
    env.state.outcome = async (e) => {
      if (e.id === 'a') {
        env.enabled.delete('t1');
        env.state.changed.forEach((f) => f()); // o ouvinte do store de preferências dispara
        return { ok: false, aborted: true };
      }
      return { ok: true };
    };
    const r = await runAutoDownload(env.deps);
    expect(env.cancelled).toEqual(['a']);
    expect(env.calls).toEqual(['a', 'c']); // b não; t2 segue
    expect(env.dismissed.has('a')).toBe(false); // foi o tema desligado, não o usuário cancelando o episódio
    expect(r.downloaded).toEqual(['c']);
  });

  it('desligar outro tema não cancela o item em andamento', async () => {
    const env = makeEnv({ t1: [ep('a', 't1', 1)], t2: [ep('c', 't2', 1)] });
    env.state.outcome = async () => {
      env.enabled.delete('t2');
      env.state.changed.forEach((f) => f());
      return { ok: true };
    };
    await runAutoDownload(env.deps);
    expect(env.cancelled).toEqual([]);
    expect(env.calls).toEqual(['a']);
  });

  it('o ouvinte é removido ao terminar', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    await runAutoDownload(env.deps);
    expect(env.state.changed).toHaveLength(0);
  });
});

describe('AutoDownloader: throttle e reentrância', () => {
  function make(env: Env) {
    let t = 1_000_000;
    const clock = vi.fn(() => t);
    const d = new AutoDownloader(env.deps, { clock });
    return { d, advance: (ms: number) => void (t += ms), clock };
  }

  it('uma execução por 10 minutos (relógio monotônico injetado)', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    const { d, advance } = make(env);
    expect((await d.run())?.downloaded).toEqual(['a']);
    env.state.lists.t = [ep('a', 't', 1), ep('b', 't', 2)];
    expect(await d.run()).toBeNull();
    advance(THROTTLE_MS - 1);
    expect(await d.run()).toBeNull();
    expect(env.calls).toEqual(['a']);
    advance(1);
    expect((await d.run())?.downloaded).toEqual(['b']);
    expect(THROTTLE_MS).toBe(10 * 60 * 1000);
  });

  it('não usa o relógio de parede: mexer em Date.now não muda nada', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    const { d } = make(env);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(0);
    await d.run();
    spy.mockReturnValue(10 * 60 * 60 * 1000);
    expect(await d.run()).toBeNull();
    spy.mockRestore();
  });

  it('nunca roda em paralelo consigo mesma', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    let release!: () => void;
    env.state.outcome = () => new Promise((r) => (release = () => r({ ok: true })));
    const { d, advance } = make(env);
    const first = d.run();
    await vi.waitFor(() => expect(env.calls).toEqual(['a']));
    advance(THROTTLE_MS * 3);
    expect(d.running).toBe(true);
    expect(await d.run()).toBeNull();
    release();
    expect((await first)?.downloaded).toEqual(['a']);
    expect(d.running).toBe(false);
    expect(env.calls).toEqual(['a']);
  });

  it('offline e celular não consomem a janela de 10 min (o gatilho online/Wi-Fi seguinte roda)', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    const { d } = make(env);
    env.state.online = false;
    expect((await d.run())?.reason).toBe('offline');
    env.state.online = true;
    env.state.conn = { type: 'cellular' };
    expect((await d.run())?.reason).toBe('cellular');
    env.state.conn = { type: 'wifi' };
    expect((await d.run())?.downloaded).toEqual(['a']);
  });

  it('uma execução que consultou o servidor consome a janela mesmo parando por limite', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.state.limit = 1;
    const { d } = make(env);
    expect((await d.run())?.reason).toBe('limite');
    expect(await d.run()).toBeNull();
  });

  it('exceção inesperada nos deps não deixa o runner travado em running', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    env.deps.refresh = async () => {
      throw new Error('idb');
    };
    const { d, advance } = make(env);
    await expect(d.run()).resolves.toMatchObject({ reason: 'erro-lista' });
    expect(d.running).toBe(false);
    advance(THROTTLE_MS);
    env.deps.refresh = async () => undefined;
    expect((await d.run())?.downloaded).toEqual(['a']);
  });
});

describe('AutoDownloader: force e callbacks', () => {
  it('force ignora a janela de 10 min mas não a reentrância; callbacks de início e fim', async () => {
    const env = makeEnv({ t: [ep('a', 't', 1)] });
    const events: string[] = [];
    const d = new AutoDownloader(env.deps, {
      clock: () => 5,
      onStart: () => events.push('start'),
      onFinish: (r) => events.push(`finish:${r.downloaded.length}`),
    });
    await d.run();
    env.state.lists.t = [ep('a', 't', 1), ep('b', 't', 2)];
    expect(await d.run()).toBeNull();
    expect((await d.run({ force: true }))?.downloaded).toEqual(['b']);
    expect(events).toEqual(['start', 'finish:1', 'start', 'finish:1']);
  });
});

describe('reasonLabel', () => {
  it('textos em pt-BR para a tela Downloads', () => {
    expect(reasonLabel('cellular')).toMatch(/sem Wi-Fi/);
    expect(reasonLabel('sem-wifi-detectado')).toMatch(/Wi-Fi/);
    expect(reasonLabel('limite')).toMatch(/limite atingido/);
    expect(reasonLabel('sem-espaco')).toMatch(/sem espaço/);
    expect(reasonLabel('desligado')).toMatch(/desligado/);
    expect(reasonLabel('offline')).toMatch(/sem conexão/);
    expect(reasonLabel('erro-lista')).toMatch(/servidor/);
    expect(reasonLabel(null)).toBeNull();
  });
});

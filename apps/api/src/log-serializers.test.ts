import { describe, expect, it } from 'vitest';
import { serializeErr } from './log-serializers.js';

const TOKEN = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';

describe('serializeErr', () => {
  it('mantém tipo, mensagem, stack, código e statusCode', () => {
    const e = Object.assign(new Error('boom'), { code: 'E_X', statusCode: 422 });
    const s = serializeErr(e);
    expect(s).toMatchObject({ type: 'Error', message: 'boom', code: 'E_X', statusCode: 422 });
    expect(String(s.stack)).toContain('boom');
  });

  it('erro do Postgres: código e nome da constraint, sem detail/where/parâmetros', () => {
    const e = Object.assign(new Error('duplicate key value violates unique constraint "x_key"'), {
      code: '23505',
      constraint_name: 'x_key',
      detail: 'Key (title)=(segredo do usuario) already exists.',
      where: 'linha com dados',
      parameters: ['valor'],
    });
    const s = serializeErr(e);
    expect(s).toMatchObject({ code: '23505', constraint: 'x_key' });
    expect(JSON.stringify(s)).not.toMatch(/segredo do usuario|linha com dados|valor"/);
    expect(s).not.toHaveProperty('detail');
  });

  it('cause: só tipo, mensagem e código, com o token do feed redigido', () => {
    const cause = Object.assign(new Error(`falha em /feed/${TOKEN}/feed.xml`), { code: 'ECONNRESET', detail: 'dado' });
    const s = serializeErr(Object.assign(new Error('externo'), { cause }));
    const c = s.cause as Record<string, unknown>;
    expect(c).toMatchObject({ type: 'Error', code: 'ECONNRESET' });
    expect(JSON.stringify(s)).not.toContain(TOKEN);
    expect(JSON.stringify(c)).not.toContain('dado');
    expect(c).not.toHaveProperty('stack');
  });

  it('validation: só os caminhos, nunca valores', () => {
    const e = Object.assign(new Error('body/title must be string'), {
      validation: [
        { instancePath: '/title', keyword: 'type', params: { type: 'string' }, message: 'must be string' },
        { instancePath: '', keyword: 'required', params: { missingProperty: 'name' } },
        { instancePath: '/mode', keyword: 'enum', params: { allowedValues: ['a', 'valor-secreto'] } },
      ],
    });
    expect(serializeErr(e).validation).toEqual(['/title', '/name', '/mode']);
    expect(JSON.stringify(serializeErr(e))).not.toContain('valor-secreto');
  });

  it('causa não-objeto e campos ausentes não quebram', () => {
    expect(() => serializeErr(Object.assign(new Error('x'), { cause: 'texto' }))).not.toThrow();
    expect(serializeErr(new Error('x'))).not.toHaveProperty('cause');
  });
});

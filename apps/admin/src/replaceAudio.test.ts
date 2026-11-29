import { describe, expect, it } from 'vitest';
import { abortedWhileCompleting, AUDIO_ACCEPT, canReplaceAudio, describeReplaceError, fileProblem } from './replaceAudio';
import { UploadError } from './upload/uploader';

describe('replaceAudio', () => {
  it('só draft, published e error permitem trocar o áudio', () => {
    expect(['draft', 'published', 'error'].every(canReplaceAudio)).toBe(true);
    expect(canReplaceAudio('processing')).toBe(false);
    expect(canReplaceAudio('uploading')).toBe(false);
  });

  it('accept usa as mesmas extensões da página Enviar', () => {
    expect(AUDIO_ACCEPT).toBe('.mp3,.m4a,.aac,.ogg,.wav,.flac');
  });

  it('valida o arquivo como o envio: vazio, formato e tamanho', () => {
    expect(fileProblem({ name: 'a.mp3', size: 10 })).toBeNull();
    expect(fileProblem({ name: 'a.mp3', size: 0 })).toBe('O arquivo está vazio.');
    expect(fileProblem({ name: 'a.exe', size: 10 })).toMatch(/Formato não suportado/);
    expect(fileProblem({ name: 'a.mp3', size: 2 * 1024 ** 3 + 1 })).toMatch(/2 GiB/);
  });

  it('mensagens em português por status', () => {
    expect(describeReplaceError(new UploadError('x', 409)).text).toMatch(/em conversão/);
    expect(describeReplaceError(new UploadError('x', 404)).text).toBe('O episódio não existe mais.');
    expect(describeReplaceError(new UploadError('x', 415)).text).toMatch(/Formato não suportado/);
    const r422 = describeReplaceError(new UploadError('O conteúdo do arquivo não corresponde à extensão.', 422));
    expect(r422.text).toMatch(/não corresponde à extensão/);
    expect(r422.text).toMatch(/não foi alterado/);
    expect(describeReplaceError(new UploadError('Falha de conexão com o servidor.')).text).toBe(
      'Falha de conexão com o servidor.',
    );
    expect(describeReplaceError(new Error('boom')).text).toMatch(/Algo deu errado/);
  });

  it('cancelamento no último passo é "não confirmado", nunca "não foi alterado"', () => {
    const f = abortedWhileCompleting();
    expect(f.unconfirmed).toBe(true);
    expect(f.text).toMatch(/Confira o episódio|confira o episódio/);
    expect(f.text).not.toMatch(/não foi alterado/);
  });

  it('não confirmado: mantém a mensagem e marca para recarregar o episódio', () => {
    const e = new UploadError('Confira o episódio antes de tentar de novo.', 404);
    e.unconfirmed = true;
    expect(describeReplaceError(e)).toEqual({ text: e.message, unconfirmed: true });
  });
});

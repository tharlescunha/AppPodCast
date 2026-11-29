"""Servidor HTTP minimo em torno do Piper (TTS local, so CPU). Somente biblioteca padrao + piper-tts.

Rotas:
  GET  /health      -> 200 {"status":"ok","voices":[ids]}
  GET  /voices      -> 200 {"voices":[{"id","name","language","sampleRate"}]}
  POST /synthesize  -> audio/wav (PCM 16 bits, mono) para {"text":"...","voice":"id"}

Sem rede em tempo de execucao (as vozes ficam na imagem). Uma sintese por vez (trava) e tempo
limite por requisicao. Texto e corpo nunca vao para o log.
"""
import io
import json
import os
import sys
import threading
import wave
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_CHARS = 4000
MAX_BODY_BYTES = 64 * 1024  # 4000 caracteres em UTF-8 + folga de JSON
DEFAULT_TIMEOUT_S = 120.0
DEFAULT_VOICE = 'pt_BR-faber-medium'

NAMES = {
    'pt_BR-faber-medium': 'Faber (português do Brasil)',
    'pt_BR-cadu-medium': 'Cadu (português do Brasil)',
}


def voice_name(voice_id):
    if voice_id in NAMES:
        return NAMES[voice_id]
    parts = voice_id.split('-')
    return parts[1].capitalize() if len(parts) > 1 else voice_id


class PiperEngine:
    """Carrega todas as vozes *.onnx de uma pasta e sintetiza para WAV em memoria."""

    def __init__(self, voices_dir):
        from piper import PiperVoice  # importado aqui: os testes usam um motor falso

        self.voices = {}
        self.info = []
        # voz padrao (a primeira da lista) primeiro; as demais em ordem alfabetica
        for name in sorted(os.listdir(voices_dir), key=lambda n: (n != DEFAULT_VOICE + '.onnx', n)):
            if not name.endswith('.onnx'):
                continue
            vid = name[: -len('.onnx')]
            model = os.path.join(voices_dir, name)
            self.voices[vid] = PiperVoice.load(model, config_path=model + '.json')
            cfg = self.voices[vid].config
            self.info.append(
                {
                    'id': vid,
                    'name': voice_name(vid),
                    'language': vid.split('-')[0].replace('_', '-'),
                    'sampleRate': int(cfg.sample_rate),
                }
            )
        if not self.voices:
            raise RuntimeError('nenhuma voz encontrada em ' + voices_dir)

    def synthesize(self, voice_id, text):
        buf = io.BytesIO()
        with wave.open(buf, 'wb') as wav:
            self.voices[voice_id].synthesize_wav(text, wav)
        return buf.getvalue()


class Service:
    def __init__(self, engine, timeout_s=DEFAULT_TIMEOUT_S):
        self.engine = engine
        self.timeout_s = timeout_s
        self.lock = threading.Lock()  # uma sintese por vez
        self.pool = ThreadPoolExecutor(max_workers=1)

    def voice_ids(self):
        return [v['id'] for v in self.engine.info]

    def run(self, voice_id, text):
        """Devolve (status, bytes_wav | None, codigo_de_erro)."""
        if not self.lock.acquire(timeout=self.timeout_s):
            return 503, None, 'busy'

        def job():
            try:
                return self.engine.synthesize(voice_id, text)
            finally:
                self.lock.release()  # so libera quando a sintese realmente termina

        fut = self.pool.submit(job)
        try:
            return 200, fut.result(timeout=self.timeout_s), None
        except FutureTimeout:
            return 504, None, 'timeout'
        except Exception:  # noqa: BLE001 - erro do motor: mensagem generica, sem o texto
            return 500, None, 'synthesis_failed'


MESSAGES = {
    'not_found': 'Rota não encontrada.',
    'method_not_allowed': 'Método não permitido.',
    'unsupported_media_type': 'Envie JSON (Content-Type: application/json).',
    'payload_too_large': 'Corpo grande demais.',
    'bad_request': 'JSON inválido.',
    'validation_error': 'Campos inválidos.',
    'unknown_voice': 'Voz desconhecida.',
    'busy': 'Serviço ocupado, tente de novo.',
    'timeout': 'A síntese excedeu o tempo limite.',
    'synthesis_failed': 'Falha ao sintetizar.',
}


def make_handler(service):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        server_version = 'tts'
        sys_version = ''

        def log_message(self, fmt, *args):  # nunca registra URL, corpo ou texto
            pass

        def log_request(self, code='-', size='-'):
            sys.stderr.write('%s %s\n' % (self.command, code))

        def _send(self, status, body, ctype):
            self.send_response(status)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status, obj):
            self._send(status, json.dumps(obj, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

        def _error(self, status, code, close=False):
            if close:
                self.close_connection = True
            self._json(status, {'error': code, 'message': MESSAGES[code]})

        def send_error(self, code, message=None, explain=None):  # erros do proprio http.server
            self.close_connection = True
            self._json(code, {'error': 'bad_request', 'message': MESSAGES['bad_request']})

        def do_GET(self):
            path = self.path.split('?', 1)[0]
            if path == '/health':
                return self._json(200, {'status': 'ok', 'voices': service.voice_ids()})
            if path == '/voices':
                return self._json(200, {'voices': service.engine.info})
            if path == '/synthesize':
                return self._error(405, 'method_not_allowed')
            return self._error(404, 'not_found')

        def do_POST(self):
            path = self.path.split('?', 1)[0]
            if path != '/synthesize':
                return self._error(404, 'not_found', close=True)
            ctype = (self.headers.get('Content-Type') or '').split(';')[0].strip().lower()
            if ctype != 'application/json':
                return self._error(415, 'unsupported_media_type', close=True)
            try:
                length = int(self.headers.get('Content-Length') or '')
            except ValueError:
                return self._error(400, 'bad_request', close=True)
            if length < 0:
                return self._error(400, 'bad_request', close=True)
            if length > MAX_BODY_BYTES:
                return self._error(413, 'payload_too_large', close=True)
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode('utf-8'))
            except (ValueError, UnicodeDecodeError):
                return self._error(400, 'bad_request')
            if not isinstance(data, dict):
                return self._error(422, 'validation_error')
            text = data.get('text')
            voice = data.get('voice', service.voice_ids()[0])
            if not isinstance(text, str) or not isinstance(voice, str):
                return self._error(422, 'validation_error')
            if len(text) > MAX_CHARS or not text.strip() or '\x00' in text:
                return self._error(422, 'validation_error')
            if voice not in service.voice_ids():
                return self._error(422, 'unknown_voice')
            status, wav, err = service.run(voice, text.strip())
            if wav is None:
                return self._error(status, err)
            self._send(200, wav, 'audio/wav')

        def do_PUT(self):
            self._error(405, 'method_not_allowed', close=True)

        do_DELETE = do_PATCH = do_PUT

    return Handler


def main():
    voices_dir = os.environ.get('VOICES_DIR', '/voices')
    port = int(os.environ.get('PORT', '5002'))
    timeout_s = float(os.environ.get('SYNTH_TIMEOUT_S', str(DEFAULT_TIMEOUT_S)))
    service = Service(PiperEngine(voices_dir), timeout_s)
    httpd = ThreadingHTTPServer(('0.0.0.0', port), make_handler(service))
    httpd.daemon_threads = True
    sys.stderr.write('tts pronto: %d voz(es)\n' % len(service.engine.info))
    httpd.serve_forever()


if __name__ == '__main__':
    main()

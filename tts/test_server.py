"""Testes do servidor (motor falso, sem Piper). Rodar: python -m unittest -v test_server"""
import io
import json
import threading
import time
import unittest
import urllib.error
import urllib.request
import wave
from http.server import ThreadingHTTPServer

import server


class FakeEngine:
    info = [
        {'id': 'pt_BR-a-medium', 'name': 'A', 'language': 'pt-BR', 'sampleRate': 22050},
        {'id': 'pt_BR-b-medium', 'name': 'B', 'language': 'pt-BR', 'sampleRate': 22050},
    ]

    def __init__(self, delay=0.0, fail=False):
        self.delay = delay
        self.fail = fail
        self.calls = 0
        self.active = 0
        self.max_active = 0
        self.m = threading.Lock()

    def synthesize(self, voice_id, text):
        with self.m:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            self.calls += 1
        try:
            time.sleep(self.delay)
            if self.fail:
                raise RuntimeError('segredo: ' + text)
            buf = io.BytesIO()
            with wave.open(buf, 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(22050)
                w.writeframes(b'\x00\x00' * 2205)
            return buf.getvalue()
        finally:
            with self.m:
                self.active -= 1


class Base(unittest.TestCase):
    engine_kwargs = {}
    timeout_s = 5.0

    def setUp(self):
        self.engine = FakeEngine(**self.engine_kwargs)
        self.service = server.Service(self.engine, self.timeout_s)
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.make_handler(self.service))
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = 'http://127.0.0.1:%d' % self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def req(self, method, path, body=None, headers=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        h = {'Content-Type': 'application/json'} if data is not None else {}
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()


class Basics(Base):
    def test_health(self):
        s, _, b = self.req('GET', '/health')
        self.assertEqual(s, 200)
        self.assertEqual(json.loads(b), {'status': 'ok', 'voices': ['pt_BR-a-medium', 'pt_BR-b-medium']})

    def test_voices(self):
        s, _, b = self.req('GET', '/voices')
        self.assertEqual(s, 200)
        self.assertEqual(json.loads(b)['voices'][0]['id'], 'pt_BR-a-medium')

    def test_synthesize_ok_returns_wav(self):
        s, h, b = self.req('POST', '/synthesize', {'text': 'Olá, mundo.', 'voice': 'pt_BR-b-medium'})
        self.assertEqual(s, 200)
        self.assertEqual(h['Content-Type'], 'audio/wav')
        with wave.open(io.BytesIO(b)) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate()), (1, 2, 22050))

    def test_default_voice_when_missing(self):
        s, _, _ = self.req('POST', '/synthesize', {'text': 'Olá.'})
        self.assertEqual(s, 200)

    def test_unknown_route_404_json(self):
        s, h, b = self.req('GET', '/nada?x=segredo')
        self.assertEqual(s, 404)
        self.assertNotIn(b'segredo', b)
        self.assertEqual(json.loads(b)['error'], 'not_found')

    def test_method_not_allowed(self):
        self.assertEqual(self.req('GET', '/synthesize')[0], 405)
        self.assertEqual(self.req('PUT', '/health', {'a': 1})[0], 405)


class Validation(Base):
    def post(self, body, **kw):
        return self.req('POST', '/synthesize', body, **kw)

    def test_rejects_non_json_content_type(self):
        s, _, b = self.req('POST', '/synthesize', raw=b'{"text":"a"}', headers={'Content-Type': 'text/plain'})
        self.assertEqual(s, 415)
        self.assertEqual(json.loads(b)['error'], 'unsupported_media_type')

    def test_malformed_json(self):
        self.assertEqual(self.req('POST', '/synthesize', raw=b'{nope')[0], 400)

    def test_not_object(self):
        self.assertEqual(self.post(['a'])[0], 422)

    def test_text_rules(self):
        self.assertEqual(self.post({'text': ''})[0], 422)
        self.assertEqual(self.post({'text': '   \n'})[0], 422)
        self.assertEqual(self.post({'text': 5})[0], 422)
        self.assertEqual(self.post({})[0], 422)
        self.assertEqual(self.post({'text': 'a' * 4001})[0], 422)
        self.assertEqual(self.post({'text': 'a' * 4000})[0], 200)
        self.assertEqual(self.post({'text': 'a\x00b'})[0], 422)

    def test_unknown_voice(self):
        s, _, b = self.post({'text': 'oi', 'voice': 'en_US-x'})
        self.assertEqual(s, 422)
        self.assertEqual(json.loads(b)['error'], 'unknown_voice')

    def test_body_too_large(self):
        s, _, _ = self.req('POST', '/synthesize', raw=b'{"text":"' + b'a' * 70000 + b'"}')
        self.assertEqual(s, 413)


class Failures(Base):
    engine_kwargs = {'fail': True}

    def test_engine_error_is_generic_and_never_echoes_text(self):
        s, _, b = self.req('POST', '/synthesize', {'text': 'texto-privado'})
        self.assertEqual(s, 500)
        self.assertNotIn(b'texto-privado', b)
        self.assertNotIn(b'segredo', b)
        self.assertEqual(json.loads(b)['error'], 'synthesis_failed')


class Serialization(Base):
    engine_kwargs = {'delay': 0.15}

    def test_one_synthesis_at_a_time(self):
        res = []
        ts = [
            threading.Thread(target=lambda: res.append(self.req('POST', '/synthesize', {'text': 'oi'})[0]))
            for _ in range(4)
        ]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(res, [200] * 4)
        self.assertEqual(self.engine.max_active, 1)
        self.assertEqual(self.engine.calls, 4)


class Timeout(Base):
    engine_kwargs = {'delay': 0.6}
    timeout_s = 0.2

    def test_timeout_504_then_busy_503(self):
        s, _, b = self.req('POST', '/synthesize', {'text': 'oi'})
        self.assertEqual(s, 504)
        self.assertEqual(json.loads(b)['error'], 'timeout')
        # a primeira sintese ainda segura a trava: a seguinte espera e estoura -> 503
        s2, _, b2 = self.req('POST', '/synthesize', {'text': 'oi'})
        self.assertEqual(s2, 503)
        self.assertEqual(json.loads(b2)['error'], 'busy')


if __name__ == '__main__':
    unittest.main()

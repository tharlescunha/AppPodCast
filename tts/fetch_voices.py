"""Baixa as vozes pt-BR do Piper (rhasspy/piper-voices) na hora do build e confere o SHA-256 do modelo."""
import hashlib
import os
import sys
import urllib.request

BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/%s/pt/pt_BR/%s/%s/%s'
# (voz, qualidade, sha256 do .onnx)
VOICES = [
    ('faber', 'medium', '75e913eb463db0b6ac7ddf68d3e4c9ac19ace36dc3b710a81039b448352b8ffc'),
    ('cadu', 'medium', 'd5a662e3f606d5a49dd29ba9ce90c304ae45dd9543f8b0c773bcb0de282499de'),
]


def download(url, dest):
    with urllib.request.urlopen(url, timeout=120) as r, open(dest, 'wb') as f:
        h = hashlib.sha256()
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            h.update(b)
            f.write(b)
    return h.hexdigest()


def main(out, rev):
    os.makedirs(out, exist_ok=True)
    for name, quality, sha in VOICES:
        stem = 'pt_BR-%s-%s' % (name, quality)
        got = download(BASE % (rev, name, quality, stem + '.onnx'), os.path.join(out, stem + '.onnx'))
        if got != sha:
            sys.exit('SHA-256 de %s nao confere: %s' % (stem, got))
        download(BASE % (rev, name, quality, stem + '.onnx.json'), os.path.join(out, stem + '.onnx.json'))
        print('ok', stem)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

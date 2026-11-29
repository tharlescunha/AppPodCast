# Servico de texto para audio (Piper, CPU). Contexto de build: ./tts
# Etapa 1: instala piper-tts e baixa as vozes (a rede so e usada AQUI, no build).
FROM python:3.12-slim AS build
ARG PIPER_VERSION=1.8.0
ARG VOICES_REV=7d1912925c997866f80a3948d2122926c87a6058
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install --prefix=/install "piper-tts==${PIPER_VERSION}"
COPY fetch_voices.py /tmp/fetch_voices.py
RUN python /tmp/fetch_voices.py /voices ${VOICES_REV}

# Etapa 2: imagem final, sem ferramentas de build, nao-root, sem rede em tempo de execucao.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 VOICES_DIR=/voices PORT=5002
COPY --from=build /install /usr/local
COPY --from=build /voices /voices
COPY server.py /app/server.py
RUN useradd --system --uid 10001 --no-create-home tts
USER tts
WORKDIR /app
EXPOSE 5002
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=10 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5002/health', timeout=4).status == 200 else 1)"]
CMD ["python", "/app/server.py"]

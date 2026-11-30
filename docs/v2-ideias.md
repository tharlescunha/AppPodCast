# Ideias para a V2 (anotadas, NAO implementar agora)

## Agente de IA que sobe e consulta episodios (MCP / API)

Contexto: os episodios sao gerados com IA sobre assuntos que o dono quer estudar. Ele monta o
material em Markdown, gera o texto/roteiro e depois o audio.

Ideia: dar ao agente de IA do proprio dono uma interface (servidor MCP e/ou API com token) para:

1. **Subir episodios sozinho**: criar o tema (a "pasta"), enviar o audio e criar o episodio com
   titulo, descricao, tema e capa, sem passar pelo painel.
2. **Roteiro vinculado**: cada episodio guarda o seu Markdown (campo `notes`, que ja existe e e
   usado como roteiro) como a fonte do que foi dito.
3. **Consultar o acervo antes de criar algo novo**: com muitos episodios, ao surgir uma ideia nova
   o agente busca no acervo (a busca em titulo/descricao/roteiro ja existe), responde "esse assunto
   ja teve (nome do episodio), mas faltou X e Y" e propoe um episodio complementar. O dono decide
   se cria.

Pontos a decidir na V2:
- Autenticacao propria para o agente (token de API revogavel, separado da sessao do painel).
- Ferramentas MCP provaveis: listar/buscar episodios e temas, ler o roteiro de um episodio, criar
  tema, criar episodio com audio (reaproveitando o envio em partes e o pipeline de conversao),
  atualizar roteiro, trocar audio.
- Talvez busca semantica sobre os roteiros (hoje a busca e por texto), para achar "assunto ja
  coberto" mesmo com outras palavras.
- Integracao com o recurso opcional de texto-para-audio (perfil `tts`) para gerar o audio direto
  do roteiro.

Base ja existente no sistema: envio resumivel em partes, `notes` Markdown por episodio, busca por
`q` (inclui roteiro), temas, troca de audio, feed RSS, TTS opcional.

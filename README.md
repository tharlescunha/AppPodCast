# AppPodCast

Seu podcast de estudo, privado e no seu servidor. Você gera áudios com IA, envia pelo painel de administração e escuta no celular por um app instalável (PWA), com fila, retomada de onde parou, controles na tela de bloqueio e downloads para ouvir offline.

## Arquitetura

```
 celular (PWA)   computador (painel /admin)
        \              /
         HTTPS (Cloudflare Tunnel)
                |
          cloudflared  --------- (opcional, perfil "tunnel")
                |
        gateway (nginx :80)  <-- publicado no host em GATEWAY_PORT (padrao 8080)
         /api/*  /admin/*  /feed/*  /*
          |        |        |
         api     admin     pwa        (api: Fastify + ffmpeg; admin/pwa: estaticos)
          |
   postgres (volume pgdata)      api grava os audios no volume media
```

Serviços do `docker-compose.yml`: `postgres`, `api`, `admin`, `pwa`, `gateway` e, opcionalmente, `cloudflared` (perfil `tunnel`) e `tts` (perfil `tts`, texto para áudio). Volumes nomeados: `pgdata` (banco) e `media` (áudios e capas).

## Requisitos

- Docker com Docker Compose v2 (`docker compose version`). Linux, ou Windows com Docker Desktop.
- Espaço em disco para os áudios (o limite por arquivo é 2 GiB).
- Para o acesso de fora de casa: uma conta Cloudflare com um túnel (veja abaixo).

## Início rápido

```bash
git clone <url-do-repositorio> appodcast && cd appodcast
cp .env.example .env
```

Edite o `.env`. Em produção a API **não inicia** com valores de exemplo (prefixo `troque`), `SESSION_SECRET` com menos de 32 caracteres ou `ADMIN_PASSWORD` com menos de 12. Gere valores fortes:

```bash
openssl rand -base64 48      # use a saída em SESSION_SECRET
openssl rand -hex 24         # use a saída em POSTGRES_PASSWORD (só hexadecimal) e outra em ADMIN_PASSWORD
```

Variáveis principais do `.env`:

| Variável | Para quê |
| --- | --- |
| `GATEWAY_PORT` | porta do host que serve o app (padrão 8080) |
| `POSTGRES_PASSWORD` | senha do banco do compose |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | usuário e senha do painel, criados **só na primeira subida** |
| `SESSION_SECRET` | segredo das sessões |
| `TUNNEL_TOKEN` | token do Cloudflare Tunnel (só se usar o serviço `cloudflared`) |

Suba tudo (a primeira vez compila as imagens e demora alguns minutos):

```bash
docker compose up -d --build
docker compose ps          # tudo deve ficar "healthy"
```

Abra `http://localhost:8080/admin/` e entre com `ADMIN_USERNAME` / `ADMIN_PASSWORD`. O app do celular fica em `http://localhost:8080/`.

> `ADMIN_PASSWORD` só vale na primeira subida (usuário único). Para trocar depois, veja "Trocar a senha".

## Acesso de fora de casa (Cloudflare Tunnel)

**Já tenho um túnel.** No painel Zero Trust, no túnel existente, adicione um *Public Hostname* (por exemplo `podcast.seudominio.com`) e aponte o serviço para:

- `http://gateway:80`, se o `cloudflared` roda na mesma rede do compose deste projeto; ou
- `http://localhost:8080` (troque pela sua `GATEWAY_PORT`), se o `cloudflared` roda no próprio host.

**Quero usar o `cloudflared` embutido.** Crie um túnel, copie o token para `TUNNEL_TOKEN` no `.env`, aponte o serviço do túnel para `http://gateway:80` e suba com o perfil:

```bash
docker compose --profile tunnel up -d
```

**Segurança (importante).** O gateway confia no cabeçalho `CF-Connecting-IP` para saber o IP real do cliente (usado no limite de tentativas de login). Se a porta `GATEWAY_PORT` ficar acessível direto pela internet, qualquer pessoa pode forjar esse cabeçalho e burlar o limite. Mantenha-a só na LAN/loopback: com `cloudflared` embutido ou no host, use `GATEWAY_PORT=127.0.0.1:8080` no `.env` (a porta fica só no próprio servidor); se precisar acessar pela LAN, deixe `8080` e bloqueie a porta para a internet no firewall, sem port-forward no roteador. Como camada extra, proteja o hostname com **Cloudflare Access** (login por e-mail antes de chegar ao app). Obs.: se usar Access, o app instalado no celular precisa conseguir passar pelo desafio; teste antes.

## Primeiro uso

1. Em `/admin/`, entre e abra **Temas**: crie os temas (grupos) que quiser, como "Direito Civil" ou "Inglês".
2. Abra **Enviar** e arraste os áudios (vários de uma vez). Formatos: mp3, m4a, aac, ogg, wav e flac, até 2 GiB cada.
3. Em **Episódios**, abra cada um, ajuste título, descrição, notas, capa e tema, e clique **Publicar**. Rascunhos não aparecem no app do celular.

Detalhes do envio: o arquivo é cortado em partes de 20 MiB, enviadas com retomada (se a conexão cair, ele continua de onde parou). Isso respeita o limite de ~100 MB por requisição do túnel da Cloudflare. wav e flac são convertidos para m4a pelo servidor (o episódio fica "convertendo" até terminar). Se a conversão falhar, ele aparece como **erro** com o botão **Tentar de novo**.

## Feed RSS privado (ouvir em outros apps de podcast)

Além do app do celular, você pode assinar seus episódios em apps como **Pocket Casts, AntennaPod ou Apple Podcasts** (assinatura por URL). O feed vem **desligado**. Para ligar: no painel, abra **Ajustes**, ligue **Feed RSS privado** e copie o endereço do feed geral (todos os episódios publicados) ou o de um tema (ideal para cursos). No app de podcast, use "adicionar por URL / feed RSS".

**O endereço é uma senha.** Ele contém um código secreto e funciona *sem login*: quem tiver o endereço pode ouvir os episódios publicados. Não compartilhe nem publique. Se vazar, use **Gerar novo endereço** (o antigo para de funcionar na hora; reconfigure os apps com o novo). Desligar o feed também derruba todos os endereços imediatamente (religar restaura o mesmo endereço).

- **Só leitura e só publicados.** Rascunhos, episódios em conversão e com erro nunca aparecem; despublicar tira do feed na hora.
- **PUBLIC_BASE_URL.** Os endereços usam esta origem (ex.: `https://podcast.seudominio.com`, sem caminho). Se estiver vazia, a API deduz de `Host`/`X-Forwarded-Proto` (o gateway repassa o `Host` com a porta); atrás do túnel Cloudflare isso costuma servir, mas fixe a variável se o endereço sair errado (o painel avisa).
- **Capas do feed (Apple Podcasts).** O feed anuncia a capa do canal e dos episódios (`itunes:image` e `<image>`) como **jpeg quadrado de 1400×1400** (recorte central, fundo branco no lugar de transparência, qualidade 85, baseline), em `/feed/<token>/capa/<tipo>/<id>?size=1400&v=...`, atrás do mesmo token do feed. O app **não guarda a imagem original**, só as variantes de 256/512/1024 px: a capa de 1400 px é gravada no envio (a partir do original) para capas novas; capas enviadas antes disso são geradas no primeiro pedido a partir da variante de 1024 px, **ampliada** (fica correta para os apps, mas sem detalhe extra: reenvie a imagem original para ter a capa nítida em 1400 px). O episódio sem capa herda a do tema; o canal sem capa usa um ícone do app em 1400×1400 (`/capa/default?size=1400`). Endereços de capa antigos, sem `size` (webp 512), continuam funcionando. As rotas de capa do painel (com cookie) seguem só com 256/512/1024 em webp.
- **Feed por tema.** É do tipo `serial`: `itunes:episode` segue a ordem do tema (1 = primeiro). Os itens saem do último para o primeiro (convenção RSS); apps que ordenam por data de publicação (`pubDate` = data de criação) podem mostrar a ordem de envio em vez da ordem do tema.
- **Logs.** O token nunca vai para os logs: a API redige `/feed/<token>/...` para `/feed/***/...` e o gateway desliga `access_log` e `error_log` na rota `/feed/` (por isso falhas do upstream nesta rota não aparecem no log do nginx). Tentativas com token errado são limitadas por IP (`FEED_RATE_LIMIT_*`, padrão 30 falhas em 10 min, depois 429); quem acerta nunca é limitado.
- **Segurança.** Token de 256 bits aleatórios, comparação em tempo constante, resposta `404` idêntica para feed desligado, token errado ou recurso inexistente. O token fica em texto puro no banco (precisa ser exibido de novo no painel; quem lê o banco já controla tudo). O feed responde com `Cache-Control: private, no-store`, `X-Robots-Tag: noindex` e `Referrer-Policy: no-referrer`; cuidado com apps/serviços que enviem a URL do feed para terceiros (por exemplo, "compartilhar podcast").
- **Cloudflare Access.** Se o seu hostname estiver atrás do **Access**, o feed também será bloqueado para os apps de podcast (eles não passam pelo desafio). Crie uma regra *Bypass* para o caminho `/feed/*` (o token continua protegendo) ou use um hostname separado.

## Criar episódios a partir de texto (opcional)

Cole um roteiro de estudo no painel (**Criar do texto**), escolha uma voz em português do Brasil e o servidor gera o episódio. Tudo roda **na sua máquina**: nenhum texto sai de casa e não há chaves de API nem GPU. É um complemento **opcional**: o resto do app nunca depende dele (sem o serviço, a página só mostra como habilitar).

**Como habilitar** (na pasta do projeto, no servidor):

```bash
docker compose --profile tts up -d --build
```

Isso monta a imagem do serviço `tts` (Piper, só CPU) e o sobe junto com o resto. Na primeira vez o `build` baixa o Piper e as vozes (cerca de 1,5 min com internet rápida; depois vem do cache). A imagem ocupa **cerca de 0,7 GB** (Python slim + Piper/onnxruntime + 2 vozes de ~63 MB); deixe ~1,5 GB livres durante a montagem. As vozes são baixadas **no build**; em execução o serviço não tem rede (fica numa rede interna do Docker, sem saída para a internet) e **não é publicado no host**: só a API o acessa, em `http://tts:5002`. Para desligar: `docker compose --profile tts stop tts` (ou `down`); o app continua funcionando e a página volta a mostrar "não habilitado". Variáveis (opcionais): `TTS_URL` (padrão `http://tts:5002` no compose; fora do compose, vazio desliga o recurso) e `TTS_TIMEOUT_MS` (tempo limite por bloco, padrão 120000).

**Como usar.** No painel: **Criar do texto** → título, tema (opcional), voz e texto → **Gerar áudio**. O episódio aparece em **Episódios** com barra de progresso (blocos de ~1000 caracteres), é convertido para m4a pelo mesmo processo dos uploads e termina como **rascunho** (revise e publique como qualquer outro). O texto original (com o Markdown) fica nas **notas** do episódio. Se algo falhar, ele fica com **erro** e **Tentar de novo** reenfileira a geração.

- **Markdown simples.** Títulos viram frases com pausa, itens de lista são lidos um a um, blocos de código são ignorados, URLs viram "link" e algumas abreviações são expandidas (Dr., Sr., Prof., etc., nº, %). Escreva por extenso o que quiser ouvir de um jeito específico (siglas, números grandes, termos em inglês): não há SSML.
- **Limites.** Até **60 000 caracteres** por episódio (≈ 1 h de áudio; a estimativa da tela usa ~900 caracteres por minuto e a duração real varia com a voz). A geração é **um episódio por vez**; no teste (PC comum, sem GPU) 3,4 minutos de áudio levaram ~35 s. Durante a geração os blocos em WAV ocupam disco temporário em `media/tmp/tts` (~160 MB por hora de áudio). **O pico de disco é cerca de 2× o tamanho do WAV** (blocos + arquivo unido existem ao mesmo tempo: ~320 MB por hora de áudio, antes da conversão para m4a). O temporário é apagado ao terminar, falhar ou cancelar, e na partida da API qualquer sobra de uma queda anterior é varrida.
- **Vozes e licenças.** Vêm da coleção [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) (fixada por commit e conferida por SHA-256 no build): **Faber** (`pt_BR-faber-medium`, padrão) e **Cadu** (`pt_BR-cadu-medium`), ambas qualidade média, 22,05 kHz, dados de voz sob **CC0**. O Piper (`piper-tts`) é **GPL-3.0**; roda como serviço separado, falando só HTTP com a API. Outras vozes pt-BR do catálogo: `jeff` (medium, CC0) e `edresson` (low, 16 kHz, CC BY 4.0, exigiria citar a fonte); não incluídas. Para trocar ou acrescentar vozes, edite a lista em `tts/fetch_voices.py` e rode o `build` de novo.
- **Qualidade.** Boa para estudo, mas é voz sintética: entonação plana, sem SSML, sem pausas finas. Quem julga se serve é o seu ouvido; teste com um texto curto antes de gerar um longo.
- **Privacidade.** O texto e o título nunca vão para os logs (só ids e contagens) e o serviço de voz não grava nada em disco nem acessa a rede.
- **Problemas.** *"Serviço de voz não está no ar"*: `docker compose --profile tts ps` e `docker compose --profile tts logs tts` (precisa estar `healthy`; a primeira subida carrega as vozes em ~10 s). *Erro "o serviço de voz não respondeu"*: o serviço caiu no meio; suba de novo e use **Tentar de novo**. *Build falhou ao baixar*: sem internet no momento do build, rode de novo. *Disco*: a imagem e o cache do build crescem; `docker image ls` mostra o tamanho e `docker compose --profile tts down --rmi local` remove a imagem.

## Trocar o áudio de um episódio

Gerou o áudio de novo (ou corrigiu o arquivo)? Em vez de excluir o episódio, abra-o no painel e use **Trocar áudio…** (na caixa **Áudio**). Escolha o novo arquivo (mesmos formatos e limite de 2 GiB do envio normal) e confirme. O episódio continua o mesmo: **título, descrição, notas, tema, ordem e capa não mudam**, e ele mantém o estado (publicado continua publicado, rascunho continua rascunho; um episódio com erro volta ao estado que tinha antes da falha de conversão, ou a rascunho se não houver).

- **Progresso de escuta.** Por padrão é mantido: o app retoma de onde parou, e se a posição ficar no fim do áudio novo ele recomeça do início. Marque **Zerar o progresso de escuta** para que o episódio volte a aparecer como não ouvido, na posição 0, em todos os aparelhos (o histórico de quantas vezes foi concluído é mantido).
- **Celulares com o episódio baixado** passam a mostrar **Atualizar** (o app compara a versão do áudio) e o feed RSS já anuncia o arquivo novo. O arquivo antigo é apagado do servidor e não dá para desfazer.
- **WAV e FLAC** passam pela conversão para m4a: o episódio fica *em conversão* (indisponível, inclusive no feed) e volta sozinho ao estado de antes quando termina. Enquanto converte, não dá para trocar de novo (o painel desliga o botão; a API responde 409).
- **Arquivo inválido** (formato, conteúdo que não bate com a extensão): a troca é recusada e o episódio e o áudio atuais ficam intactos.
- **Se a conexão cair no fim do envio**, o painel avisa que não conseguiu confirmar: confira a duração e o tamanho do episódio (a página já recarrega) antes de tentar de novo.
- **Por dentro.** O áudio novo é montado em arquivo temporário e entra por `rename` atômico: quem está ouvindo o arquivo antigo termina de ouvi-lo. Banco e disco mudam juntos; uma queda no meio é desfeita na próxima partida da API (sobras `audio/<id>.<ext>.<nonce>.old` são conferidas pelo `audioVersion` e removidas ou devolvidas ao lugar).
- **Espaço em disco.** O pico durante a troca é cerca de 2× o arquivo enviado (partes + arquivo montado temporário) mais o áudio antigo até a troca terminar (≈ 4 GiB + o áudio antigo para um envio de 2 GiB).
- **API.** `POST /api/uploads/:id/complete` com `{ "replaceEpisodeId": "<uuid>", "resetProgress": false }` (o `title` é ignorado). `404 episode_not_found` e `409 episode_busy` mantêm o upload para nova tentativa; `422` descarta o upload e nada muda.

## Favoritos, velocidade por tema e marcar tema inteiro

- **Ouvir depois (favoritos).** Toque no coração do episódio para guardá-lo em **Ouvir depois**. Os favoritos são sincronizados com o servidor e aparecem em todos os seus aparelhos (recarregue o app no outro aparelho para vê-los).
- **Velocidade por tema.** No player, a velocidade escolhida vale **só para este tema** (a escolha fica guardada para os próximos episódios dele, inclusive no avanço automático para outro tema). Para aplicar a mesma velocidade a todos, use **Usar em todos os temas**.
- **Marcar um tema inteiro.** Na página do tema, abra **Mais ações** e use **Marcar todos como ouvidos** ou **Marcar todos como não ouvidos**. Sem internet a ação fica **na fila** e é enviada quando a conexão volta. O episódio que está tocando não é alterado.
- **Atualizar na mão.** O botão de atualizar (no topo do app) busca agora as novidades do servidor; o aviso **Atualizado** confirma.

## Estatísticas de escuta

O app mostra a tela **Sua escuta** (Ajustes e cartão no Início): tempo ouvido na semana, comparação com a semana anterior, gráfico de 7 e 30 dias, sequência de dias e temas mais ouvidos. O painel de administração mostra "Horas ouvidas na semana" e "Sequência de dias".

- **Tempo ouvido é tempo de áudio**, não de relógio: ouvir 10 minutos a 1,5x conta 15 minutos. Só conta enquanto o áudio toca (inclusive com a tela bloqueada); pausas, buscas para frente/trás e travamentos não contam.
- Os dias seguem a **data do aparelho** (fuso do celular). A sequência conta os dias seguidos com pelo menos 1 minuto de escuta, até hoje (ou ontem, se hoje ainda não chegou a 1 minuto).
- O app acumula a escuta e envia em lotes (a cada 30 s de áudio, ao pausar e ao fechar). Sem internet, os lotes ficam guardados no aparelho e seguem quando a conexão volta; um lote nunca é somado duas vezes.
- O que fica guardado no servidor: apenas **segundos por dia e por tema** (nenhum episódio, horário ou dado pessoal). Os dados são de um só dono (o usuário do painel), ficam no Postgres e entram automaticamente no backup e na restauração. Apagar um tema mantém o histórico (passa a contar como "Sem tema").

## Instalar o app no celular

- **iPhone (Safari):** abra o endereço do app, toque em **Compartilhar** e depois em **Adicionar à Tela de Início**. Abra pelo ícone criado.
- **Android (Chrome):** abra o endereço, menu **⋮** e **Instalar app** (ou **Adicionar à tela inicial**).

Entre com o mesmo usuário e senha do painel.

No app: fila e reprodução contínua, velocidade (por tema), ±15 s, soneca, retomada da posição e controles na tela de bloqueio/fone/carro. O progresso é sincronizado com o servidor: você pode parar no celular e continuar em outro aparelho (a escrita mais recente vence). Para ouvir sem internet, toque em **Baixar** no episódio (ou **Baixar tema inteiro**) enquanto estiver no Wi-Fi; a aba **Downloads** gerencia o que está salvo. Se um episódio for apagado no painel, o download correspondente some do aparelho.

## Trocar a senha do painel

```bash
read -rs -p 'Nova senha: ' NOVA_SENHA; echo      # digita sem aparecer na tela nem no historico
docker compose exec -T -e NOVA_SENHA="$NOVA_SENHA" api npm run set-password
unset NOVA_SENHA
```

(Também funciona `docker compose exec api npm run set-password -- '<senha>'`, mas a senha fica no histórico do shell.)

Isso troca a senha do usuário único e encerra todas as sessões abertas. Alterar `ADMIN_PASSWORD` no `.env` depois da primeira subida **não** troca a senha.

## Backup e restauração

Backup completo (banco + mídia) em uma pasta datada:

```bash
bash scripts/backup.sh /caminho/dos/backups            # cria appodcast-AAAAMMDD-HHMM/
bash scripts/backup.sh --keep 14 /caminho/dos/backups  # e mantém só os 14 mais recentes
```

Cada backup tem `db.sql.gz` (pg_dump feito dentro do container), `media.tar.gz` e `MANIFEST.txt` (data, commit, tamanhos e sha256). O script confere a integridade antes de concluir e não deixa backup pela metade. Ele não imprime segredos, mas **o backup contém todos os seus dados, o hash da senha do painel e o endereço secreto do feed RSS (em texto puro)**: trate cada backup como um segredo (disco protegido, cópia fora de casa criptografada, nunca em pasta compartilhada).

Backup diário às 03:30 com `cron` (`crontab -e` do usuário que roda o Docker), mantendo 14. O `cd` é necessário (o compose precisa achar o `docker-compose.yml` e o `.env`); o log fica na sua home:

```cron
30 3 * * * cd /caminho/appodcast && bash scripts/backup.sh --keep 14 /mnt/backup/appodcast >> "$HOME/appodcast-backup.log" 2>&1
```

Se o seu projeto compose tem outro nome, outro arquivo ou `.env` em outro lugar, use a variável `DC` (vale para `backup.sh` e `restore.sh`): `DC="docker compose -p meu-projeto --env-file /caminho/.env" bash scripts/backup.sh /destino`. O padrão é `docker compose` na pasta do repositório.

Uma cópia na mesma máquina não protege contra falha do disco: copie a pasta de backups para outro disco ou máquina (`rsync -a /mnt/backup/appodcast/ usuario@outro:/destino/`).

Restaurar (SUBSTITUI banco e mídia atuais):

```bash
bash scripts/restore.sh /caminho/dos/backups/appodcast-20261128-0330
```

O script valida os arquivos e os sha256, mostra o que será sobrescrito e exige que você digite `restaurar`. Ele para `api` e `gateway`, restaura o banco e a mídia e sobe a stack de novo. Depois de restaurar em uma máquina nova, a senha do painel é a que existia no backup. O `.env` não faz parte do backup: guarde uma cópia dele à parte.

**Depois de QUALQUER restauração, abra Ajustes e clique em "Gerar novo endereço" se o endereço do feed já foi revogado ou vazou alguma vez.** Um backup antigo traz de volta o endereço que valia na época dele, inclusive um que você já tinha revogado (o `restore.sh` repete esse lembrete no fim). Depois de gerar o novo, atualize os apps de podcast.

Backups de versões anteriores do app restauram normalmente em uma versão mais nova: o `restore.sh` recria o schema do banco dentro da mesma transação (se algo falhar, nada do banco muda) e a API aplica no start as migrações que o backup ainda não tinha. O inverso (backup novo em código antigo) não é suportado.

Testar os scripts (usa o projeto compose descartável `appodcast-backup-test`, porta 18081): `npm run test:backup`.

## Notas de segurança

- **Mutações só do próprio site.** Toda requisição que altera algo (POST, PUT, PATCH, DELETE, em qualquer caminho: a checagem não depende do endereço, então variações como `/%61pi/...` não a contornam) é recusada com 403 quando o navegador informa `Sec-Fetch-Site` diferente de `same-origin` ou `none` (ou seja, vinda de outro site), antes de ler o corpo ou autenticar. Sem o cabeçalho (curl, scripts, navegadores antigos) a requisição passa como antes. É uma camada a mais além do cookie `SameSite` e de exigir JSON; o painel e o PWA, que falam com a API na mesma origem, não são afetados.
- **Gateway: não suba o `error_log` acima de `notice`.** Em `debug`/`info` o nginx registra linhas de requisição inválidas (por exemplo, `GET /feed/<token>` malformado) e o token do feed iria para o log. A rota `/feed/` já desliga `access_log` e manda o `error_log` para `/dev/null`; o log global deve continuar em `notice` ou mais quieto.

## Atualizar

```bash
git pull
docker compose up -d --build
```

As migrações do banco rodam sozinhas quando a API sobe. Faça um backup antes.

## Solução de problemas

- **Login dá 429 ("Muitas tentativas")**: são 5 falhas por minuto por IP; espere um minuto.
- **Feed RSS dá 404**: o feed está desligado, o endereço foi trocado ("Gerar novo endereço") ou há um caractere a menos/a mais na URL; copie de novo em **Ajustes**. **429**: muitas tentativas com endereço errado deste IP; espere 10 minutos.
- **Túnel mostra 502/1033**: confira `docker compose ps` (o `gateway` precisa estar `healthy`), o serviço do hostname no Cloudflare (`http://gateway:80` ou `http://localhost:8080`) e `docker compose logs -f cloudflared` se usar o embutido.
- **API não sobe**: `docker compose logs api`. Valores de exemplo, `SESSION_SECRET` curto ou `ADMIN_PASSWORD` curta são recusados em produção.
- **Disco cheio**: veja `docker system df` e o tamanho do volume `media`; apague episódios antigos no painel e rode backups com `--keep`.
- **"Criar do texto" diz que o serviço de voz não está habilitado**: rode `docker compose --profile tts up -d --build` (veja a seção sobre texto para áudio).
- **Conversão de wav/flac falhou**: o episódio fica com estado **erro** no painel, com a mensagem; use **Tentar de novo** ou envie o arquivo em mp3/m4a.
- **Logs**: `docker compose logs -f api` (ou `gateway`, `postgres`).
- **App não atualiza no celular**: a versão nova é aplicada sozinha, sem aviso, quando nada está tocando (ou na próxima vez que você abrir o app). Se não mudou, feche o app por completo e abra de novo.

## Desenvolvimento e testes

```bash
npm install
npm test                 # testes de todos os pacotes (os da API precisam de um Postgres, veja docker-compose.dev.yml)
npm run build
npm run smoke:compose    # stack completa em projeto descartável (porta 18080)
npm run test:backup      # backup/restauração ponta a ponta (porta 18081)
npm run e2e              # Playwright com o Chrome/Edge do sistema (porta 18082)
```

**Não rode a suíte da API em paralelo no mesmo banco.** Os testes da API compartilham um único Postgres (`podcast_test`) e limpam as tabelas entre os casos: duas execuções ao mesmo tempo (dois terminais, ou o `npm test` junto de um `vitest` avulso) se atrapalham e geram falhas que não são reais. Rode uma de cada vez. Os limites do feed (`FEED_RATE_LIMIT_MAX` e `FEED_RATE_LIMIT_WINDOW_MS`) também podem ser definidos no `.env`: o compose os repassa à API, e vazio vale o padrão.

## Limitações conhecidas

- Usuário único; sem cadastro de outras pessoas.
- O app depende de HTTPS para instalar e para o service worker (o túnel da Cloudflare já entrega); `http://localhost` funciona só para testar.
- Só **pode ser confirmado em aparelho real**, e por isso está em [docs/checklist-aparelho-real.md](docs/checklist-aparelho-real.md): botões anterior/próximo versus ±15 s na tela de bloqueio do iPhone, controles do carro/Bluetooth, avanço automático com a tela bloqueada, arrastar a barra no Safari, arquivos offline muito grandes (≥ 100 MB) no iOS e a remoção de downloads pelo sistema (o iOS pode limpar o armazenamento do app).
- Arquivos muito grandes baixados para offline são montados em memória antes de gravar; em aparelhos com pouca RAM prefira baixar episódios menores.
- A restauração substitui tudo: não há restauração parcial (um episódio só).

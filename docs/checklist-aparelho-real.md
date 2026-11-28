# Checklist em aparelho real (iPhone e Android)

Estes pontos não dá para provar em testes automáticos: dependem do Safari/Chrome reais, do iOS/Android e da rede. Faça uma passada em cada aparelho e anote o resultado.

Como usar: marque `[x]` quando o esperado acontecer; se não acontecer, escreva em "Observado" o que viu (e o modelo/versão do aparelho). Itens marcados com **RISCO** são os que mais podem falhar.

- Aparelho 1: ______________________ (modelo, iOS/Android, versão)
- Aparelho 2: ______________________
- Endereço testado (precisa ser https, pelo túnel): ______________________
- Data: ____ / ____ / ______

Preparação: tenha 3 episódios publicados no mesmo tema (um deles com mais de 5 min), um episódio com wav/flac enviado e um arquivo grande (> 100 MB) para o item 17. Tenha o painel aberto no computador.

## 1. Instalação

- [ ] **1.1 Instalar o app.** iPhone: Safari, Compartilhar, Adicionar à Tela de Início. Android: Chrome, menu, Instalar app.
  Esperado: ícone na tela inicial; ao abrir, o app abre em tela cheia, sem barra do navegador.
  Observado: ______________________________________________
- [ ] **1.2 Login.** Entre com usuário e senha do painel.
  Esperado: cai na tela Início; fechar e abrir o app mantém a sessão.
  Observado: ______________________________________________
- [ ] **1.3 Primeira carga com rede.** Navegue por Início, Biblioteca e um tema uma vez, depois feche e abra o app.
  Esperado: abre rápido, capas e listas aparecem.
  Observado: ______________________________________________

## 2. Reprodução e tela bloqueada

- [ ] **2.1 Tocar.** Toque em play num episódio.
  Esperado: toca em poucos segundos; título e capa aparecem no mini-player.
  Observado: ______________________________________________
- [ ] **2.2 Tela bloqueada.** Com o episódio tocando, bloqueie a tela por 2 minutos.
  Esperado: o áudio continua sem cortes.
  Observado: ______________________________________________
- [ ] **2.3 Tela de bloqueio: dados.** Acenda a tela.
  Esperado: título do episódio, nome do tema e a capa (artwork) aparecem no player do sistema; a barra de posição anda.
  Observado: ______________________________________________
- [ ] **2.4 Tela de bloqueio: controles.** Use play/pausa e arraste a barra de posição pela tela de bloqueio.
  Esperado: pausa/retoma; a posição muda onde você arrastou.
  Observado: ______________________________________________
- [ ] **2.5 RISCO iOS: anterior/próximo versus ±15 s.** Na tela de bloqueio do iPhone, veja quais botões aparecem.
  Esperado: o iOS mostra ou anterior/próximo, ou voltar/avançar 15 s (ele decide quando os dois estão registrados). Anote qual aparece e se você prefere o outro (se preferir ±15 s, pedir para não registrar anterior/próximo).
  Observado: ______________________________________________
- [ ] **2.6 Carro/Bluetooth.** Conectado ao carro ou a um fone, use play/pausa, próximo e anterior.
  Esperado: cada botão faz o que se espera; o título aparece no painel do carro.
  Observado: ______________________________________________

- [ ] **2.7 Ligação telefônica.** Com um episódio tocando, receba (ou faça) uma ligação e encerre-a.
  Esperado: o áudio pausa na ligação; ao terminar, o app retoma sozinho ou fica pausado no mesmo ponto (anote qual) e nunca toca por cima da ligação.
  Observado: ______________________________________________
- [ ] **2.8 Desconectar o fone.** Com fone com fio ou Bluetooth tocando, desconecte-o.
  Esperado: o áudio pausa na hora (não sai no alto-falante).
  Observado: ______________________________________________

## 3. Controles no app

- [ ] **3.1 Arrastar a barra no Safari (iPhone).** Na tela do player, arraste a barra para frente e para trás várias vezes, também perto do fim.
  Esperado: pula para o ponto certo e continua tocando, sem travar e sem voltar ao início.
  Observado: ______________________________________________
- [ ] **3.2 ±15 s.** Toque em voltar 15 e avançar 15.
  Esperado: a posição muda exatamente 15 s.
  Observado: ______________________________________________
- [ ] **3.3 Velocidade.** Troque entre as velocidades.
  Esperado: o som muda de velocidade, sem ficar agudo/grave demais; a velocidade fica guardada.
  Observado: ______________________________________________
- [ ] **3.4 Retomar.** Pause no meio, feche o app por completo, abra de novo e toque no mesmo episódio.
  Esperado: continua perto de onde parou (diferença de poucos segundos).
  Observado: ______________________________________________
- [ ] **3.5 Sincronizar com outro aparelho.** Ouça 1 min no celular; abra o app no outro aparelho (ou no navegador do computador).
  Esperado: o episódio aparece "Em andamento" na posição do celular.
  Observado: ______________________________________________
- [ ] **3.6 RISCO: retomar a quente entre aparelhos.** No celular A, ouça um episódio até ~10 min, pause e bloqueie a tela (o app fica em segundo plano, NÃO feche). No aparelho B, avance o mesmo episódio até ~30 min e pause. Volte ao celular A, desbloqueie e toque em play no mini-player (ou em Continuar na Início).
  Esperado: continua a partir de ~30 min (a posição do B), não dos 10 min; depois de uns segundos, abra o B e confirme que a posição não voltou para trás.
  Observado: ______________________________________________
- [ ] **3.7 Marcar não ouvido, ouvir de novo, fechar e abrir.** Em um episódio já ouvido, toque em "Marcar como não ouvido" (teste também com o modo avião ligado e depois desligado). Toque em Reproduzir, ouça até ~5 min, feche o app por completo e abra de novo.
  Esperado: o status muda na hora (mesmo sem rede) e vira "Em andamento"; ao reabrir, continua dos ~5 min (não do zero); o painel/outro aparelho mostra "Em andamento". Um episódio ouvido até o fim e tocado de novo recomeça do início.
  Observado: ______________________________________________

## 4. Avanço automático e soneca

- [ ] **4.1 RISCO: avanço automático com a tela bloqueada.** Coloque um episódio perto do fim (arraste a barra até faltar ~20 s), bloqueie a tela e espere o fim.
  Esperado: o próximo episódio da lista começa sozinho, sem precisar desbloquear. Se parar, anote em que aparelho/versão.
  Observado: ______________________________________________
- [ ] **4.2 Soneca.** Ative a soneca de 15 min (ou "fim do episódio") e bloqueie a tela.
  Esperado: o áudio pausa no tempo certo (e, no "fim do episódio", não começa o próximo).
  Observado: ______________________________________________

## 5. Offline

- [ ] **5.1 Baixar um episódio.** No Wi-Fi, abra um episódio e toque em Baixar para ouvir offline.
  Esperado: "Baixando N%" vira "Baixado"; a aba Downloads mostra 1 episódio e o tamanho.
  Observado: ______________________________________________
- [ ] **5.2 Tocar sem rede.** Ative o modo avião, feche e abra o app pelo ícone.
  Esperado: aparece o aviso de sem conexão; em Downloads o episódio, a capa e o tema aparecem; toca normalmente.
  Observado: ______________________________________________
- [ ] **5.3 RISCO: arrastar a barra e ±15 s offline.** Ainda sem rede, arraste a barra e use ±15 s no episódio baixado.
  Esperado: pula sem demora e continua tocando. Teste também com um episódio grande (≥ 100 MB) baixado: o app serve o arquivo por Range pelo service worker, comportamento sensível no Safari/iOS.
  Observado: ______________________________________________
- [ ] **5.4 Baixar um tema inteiro.** De volta ao Wi-Fi, abra um tema e toque em Baixar tema inteiro.
  Esperado: pergunta quantos episódios e quantos MB (e avisa sobre dados móveis); depois todos ficam Baixados.
  Observado: ______________________________________________
- [ ] **5.5 Apagar no painel.** No computador, apague um episódio que está baixado. No celular, com rede, abra o app e espere alguns segundos.
  Esperado: o episódio some da lista e dos Downloads; se estava tocando, o player pula para o próximo.
  Observado: ______________________________________________
- [ ] **5.6 Áudio novo de um episódio baixado.** O painel não tem "trocar áudio" no episódio: o áudio de um episódio nunca muda depois do envio. Para simular, abra o episódio baixado no painel, anote o título, exclua-o e envie o arquivo corrigido com o mesmo título e tema (vira outro episódio). No celular, com rede, abra o app.
  Esperado: o download do episódio excluído some e o novo aparece na lista para baixar. (O botão "Atualizar download" só aparece se o servidor trocar o `audioVersion` de um mesmo episódio, o que hoje só ocorre por intervenção no banco; se quiser testá-lo, avise para criarmos um jeito.)
  Observado: ______________________________________________
- [ ] **5.7 RISCO iOS: remoção pelo sistema.** Deixe o app sem uso por alguns dias (ou limpe os dados do Safari) e abra Downloads.
  Esperado: itens apagados pelo iOS aparecem como "Download removido pelo sistema" com Baixar de novo (que pergunta antes). Anote quanto tempo levou até acontecer.
  Observado: ______________________________________________
- [ ] **5.8 Início offline.** Sem rede, abra Início.
  Esperado: aparece "Você está sem conexão. Veja seus downloads."
  Observado: ______________________________________________

- [ ] **5.9 RISCO iOS: download grande na memória.** No iPhone, baixe um episódio com mais de 100 MB (de preferência 150 a 300 MB) com outros apps abertos e com o app em primeiro plano até o fim.
  Esperado: o download termina sem o Safari recarregar a página sozinho; "Baixado" aparece e o episódio toca offline. O download agora grava em streaming no cache (não junta o arquivo na memória); se a página recarregar no meio, anote o tamanho e a hora.
  Observado: ______________________________________________

## 6. Upload pelo túnel

- [ ] **6.1 RISCO: arquivo > 100 MB.** No computador, pelo endereço do túnel (não localhost), envie um áudio com mais de 100 MB (wav serve).
  Esperado: envia em partes de 20 MiB sem erro 413/524; no wav, o episódio vira "convertendo" e depois fica pronto. Anote tempo e tamanho.
  Observado: ______________________________________________
- [ ] **6.2 Retomada.** Durante um envio grande, desligue o Wi-Fi do computador por 20 s e ligue de novo.
  Esperado: o envio continua de onde parou (ou mostra erro com Tentar de novo, que retoma).
  Observado: ______________________________________________

## 7. Atualização do app

- [ ] **7.1 Fluxo de atualização.** Depois de publicar uma versão nova (`git pull && docker compose up -d --build`), abra o app instalado.
  Esperado: aparece aviso de nova versão; ao aceitar, o app recarrega na versão nova sem perder login nem downloads.
  Observado: ______________________________________________

## 8. Bateria e dados

- [ ] **8.1 Bateria.** Ouça 1 hora com a tela bloqueada, em Wi-Fi.
  Esperado: consumo parecido com outros apps de áudio (anote a % gasta).
  Observado: ______________________________________________
- [ ] **8.2 Dados móveis.** Com dados móveis, ouça 10 min e veja o consumo do app nos ajustes do aparelho.
  Esperado: coerente com o tamanho do áudio (um mp3 de 10 min de 64 kbps usa ~5 MB); sem consumo em segundo plano com o app parado.
  Observado: ______________________________________________

## 9. Só se usar Cloudflare Access

- [ ] **9.1 Instalar e entrar atrás do Access.** Com o hostname protegido pelo Cloudflare Access, instale o app (item 1.1) e abra-o pelo ícone; faça o desafio do Access e depois o login do app.
  Esperado: o desafio abre dentro do app instalado, a sessão do Access dura o suficiente (anote a duração) e, depois de expirar, o app volta ao desafio sem ficar em tela branca. Downloads offline continuam tocando sem rede.
  Observado: ______________________________________________

## Resultado

- Itens com falha (número e resumo): ______________________________________________
- Pode usar no dia a dia? [ ] sim  [ ] com ressalvas  [ ] não

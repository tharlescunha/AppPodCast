# Checklist em aparelho real (iPhone e Android)

Estes pontos não dá para provar em testes automáticos: dependem do Safari/Chrome reais, do iOS/Android e da rede. Faça uma passada em cada aparelho e anote o resultado.

Como usar: marque `[x]` quando o esperado acontecer; se não acontecer, escreva em "Observado" o que viu (e o modelo/versão do aparelho). Itens marcados com **RISCO** são os que mais podem falhar.

- Aparelho 1: ______________________ (modelo, iOS/Android, versão)
- Aparelho 2: ______________________
- Endereço testado (precisa ser https, pelo túnel): ______________________
- Data: ____ / ____ / ______

Preparação: tenha 3 episódios publicados no mesmo tema (um deles com mais de 5 min), um episódio com wav/flac enviado e um arquivo grande (> 100 MB) para o item 17. Tenha o painel aberto no computador. Para os itens 10 a 14 (fase 2): um episódio criado do texto com roteiro longo, 2 temas com episódios novos para o download automático, o Feed RSS privado ligado e o serviço de voz habilitado (`docker compose --profile tts up -d --build`).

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
- [ ] **5.6 Trocar o áudio de um episódio baixado.** No painel, abra o episódio que está baixado no celular, use **Trocar áudio…** e envie um MP3 diferente. No celular, com rede, abra o app.
  Esperado: o episódio mostra a ação **Atualizar**; sem rede, o arquivo antigo continua tocando a partir da página Downloads; no Wi-Fi com download automático ligado, o arquivo novo é baixado sozinho e a ação some. Repita marcando **Zerar o progresso de escuta**: o episódio aparece como não ouvido no celular (sem badge de ouvido ou em andamento). Repita com um WAV: o episódio mostra "em atualização" e o download existente não é removido.
  Limitação conhecida: sem rede, um download desatualizado numa fila montada com dados novos (Início ou tema) diz "Sem conexão" nesse item até ser atualizado; pela página Downloads ele toca normalmente.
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

## 10. Retomar o último episódio (fase 2)

- [ ] **10.1 Reabrir pausado na posição certa.** Ouça um episódio até ~8 min, pause e feche o app por completo. Abra de novo pelo ícone, sem tocar em nada.
  Esperado: o player (mini-player ou Início, "Continuar ouvindo") mostra o mesmo episódio, **pausado**, na posição em que parou (diferença de poucos segundos); nada toca sozinho.
  Observado: ______________________________________________
- [ ] **10.2 RISCO iOS: tocar depois de restaurar.** Logo após o item 10.1, toque em play uma vez.
  Esperado: toca na hora, da posição restaurada. O Safari/iOS só libera áudio depois de um toque, então o app não pode ter tentado tocar sozinho; se o play não funcionar na primeira tentativa, anote.
  Observado: ______________________________________________
- [ ] **10.3 Não sobrescrever a posição mais nova de outro aparelho.** No aparelho A, ouça um episódio até ~10 min e feche o app. No aparelho B, avance o mesmo episódio até ~30 min e pause. Volte ao A (teste também com o modo avião ligado e depois desligado) e abra o app.
  Esperado: depois de sincronizar, o A mostra ~30 min (a posição do B). Abrir o A **não** pode gravar a posição antiga (~10 min) por cima da do B: confira no B que continua em ~30 min.
  Observado: ______________________________________________

## 11. Roteiro e notas (folha "Texto")

- [ ] **11.1 RISCO iOS: gesto de voltar fecha a folha, não o player.** Num episódio com notas/roteiro, toque em **Texto** (ou "Roteiro e notas"). Faça o gesto de voltar (iPhone: deslizar da borda esquerda; Android: gesto/botão voltar).
  Esperado: a folha fecha e você continua na tela do player, com o áudio como estava. Repita tocando no botão de fechar e na tecla Esc (teclado externo): fecha uma única vez. Dois toques rápidos no fechar não podem sair do player.
  Observado: ______________________________________________
- [ ] **11.2 A+ e A−.** Com a folha aberta, use A+ e A− várias vezes; feche e abra a folha de novo.
  Esperado: o tamanho da letra muda a cada toque, para nos limites (não passa do menor/maior) e fica guardado na próxima abertura.
  Observado: ______________________________________________
- [ ] **11.3 Notas longas.** Abra um episódio criado do texto com um roteiro longo (vários milhares de caracteres, com títulos, listas e links).
  Esperado: abre sem travar, rola com fluidez, o áudio não engasga, os links funcionam e o texto não vaza da tela na horizontal.
  Observado: ______________________________________________

## 12. Downloads automáticos (fase 2)

Preparação: marque 2 temas para download automático (cada um com 2 ou 3 episódios novos publicados).

- [ ] **12.1 RISCO iOS: pergunta uma vez por sessão.** No iPhone, com Wi-Fi, abra o app e deixe a verificação automática rodar.
  Esperado: se o iOS não consegue confirmar que é Wi-Fi, o app pergunta **uma vez** por sessão se pode baixar agora; "Não" não repete a pergunta até fechar e abrir o app. "Sim" baixa os episódios novos.
  Observado: ______________________________________________
- [ ] **12.2 Android em dados móveis não baixa.** No Android, desligue o Wi-Fi (só dados móveis, ou economia de dados ligada) e abra o app.
  Esperado: nada é baixado sozinho; em Downloads aparece o motivo ("sem Wi-Fi..."). Ao voltar o Wi-Fi, a próxima verificação baixa.
  Observado: ______________________________________________
- [ ] **12.3 Desmarcar um tema cancela só os automáticos.** Com um download automático em andamento, desmarque o tema. Baixe também à mão um episódio desse mesmo tema.
  Esperado: os downloads automáticos pendentes desse tema são cancelados; o episódio que **você** baixou à mão **não** é cancelado nem apagado; o outro tema marcado continua normal. Anote o que aconteceu com os já baixados automaticamente.
  Observado: ______________________________________________
- [ ] **12.4 Limite de armazenamento respeitado.** Em Ajustes, escolha o menor limite (ou um valor logo acima do que já está baixado) e publique episódios novos nos temas marcados.
  Esperado: o download automático para antes de passar do limite, com o motivo "limite atingido" em Downloads; nada é apagado.
  Observado: ______________________________________________
- [ ] **12.5 Só roda com o app aberto.** Publique um episódio novo num tema marcado, **feche o app por completo** e espere 15 min. Abra o app.
  Esperado: nada foi baixado enquanto o app estava fechado (não há download em segundo plano: é uma limitação conhecida); ao abrir, a verificação roda e baixa o episódio novo.
  Observado: ______________________________________________

## 13. Feed RSS em apps de podcast (fase 2)

Preparação: no painel, em Ajustes, ligue o Feed RSS privado e copie o endereço geral e o de um tema com 3 ou mais episódios (de preferência com capa).

- [ ] **13.1 Pocket Casts.** Adicione o feed pelo endereço (adicionar por URL / feed RSS).
  Esperado: o podcast aparece com título e capa e os episódios tocam. **Atenção à privacidade:** o Pocket Casts busca o feed pelos servidores deles, então o endereço (que é uma senha) fica com um terceiro; use só se aceitar isso e, se parar de usar, gere um novo endereço.
  Observado: ______________________________________________
- [ ] **13.2 AntennaPod (Android) ou Apple Podcasts (iPhone).** Assine o mesmo feed num deles.
  Esperado: assina sem erro, mostra capa e descrição e baixa/toca os episódios.
  Observado: ______________________________________________
- [ ] **13.3 Ordem e série do tema.** Assine o feed de um tema com a ordem personalizada.
  Esperado: o app segue a ordem do tema (episódio 1, 2, 3...), tratado como série; se o app ordenar por data, anote como ficou (a ordem de envio pode aparecer no lugar da ordem do tema).
  Observado: ______________________________________________
- [ ] **13.4 Capas.** Confira a capa do podcast, a do tema e a de um episódio com capa própria.
  Esperado: aparecem nítidas; sem capa, aparece a capa padrão (sem imagem quebrada).
  Observado: ______________________________________________
- [ ] **13.5 RISCO: arrastar a barra (Range) no app de podcast.** Num episódio longo tocando pelo feed, arraste a barra para o meio e perto do fim.
  Esperado: pula sem recomeçar do zero e sem erro (o servidor atende por Range); a duração aparece certa antes de tocar.
  Observado: ______________________________________________
- [ ] **13.6 "Gerar novo endereço" derruba o antigo.** No painel, em Ajustes, clique em **Gerar novo endereço** e confirme. No app de podcast, atualize o feed antigo.
  Esperado: o endereço antigo passa a dar erro/404 na hora (o app mostra falha ao atualizar) e o novo funciona quando cadastrado. Confirme também no navegador do celular: o endereço antigo mostra "não encontrado".
  Observado: ______________________________________________
- [ ] **13.7 Atrás do Cloudflare Access (só se usar).** Com o hostname protegido pelo Access, tente assinar o feed.
  Esperado: sem regra, o app de podcast falha (recebe a página de login do Access). Crie uma regra **Bypass** para o caminho `/feed/*` e repita: assina e toca. O token continua sendo a proteção.
  Observado: ______________________________________________

## 14. Criar do texto, temas e ordem (fase 2)

- [ ] **14.1 Qualidade de escuta num texto longo.** Gere um episódio a partir de um texto longo (2 a 5 mil palavras) e ouça pelo menos 10 minutos no celular, de preferência com fone.
  Esperado: voz compreensível, pausas razoáveis entre frases e títulos, sem cortes no meio de palavras nem emendas audíveis entre os blocos. Anote o que incomoda (siglas, números, termos em inglês).
  Observado: ______________________________________________
- [ ] **14.2 Barra de progresso.** Durante a geração, observe o episódio na lista do painel.
  Esperado: a barra avança por blocos até o fim e o episódio vira rascunho (convertido para m4a) sem precisar recarregar a página.
  Observado: ______________________________________________
- [ ] **14.3 Publicar e tocar no celular.** Publique o episódio e abra o app no celular (com rede).
  Esperado: aparece no tema escolhido, com as notas (o texto original) na folha **Texto**; toca com a tela bloqueada e a barra anda direito (duração correta).
  Observado: ______________________________________________
- [ ] **14.4 Reordenar temas e "Sem tema" no app.** No painel, mude a ordem dos temas e deixe um episódio publicado sem tema. Abra o app no celular (atualize).
  Esperado: a Biblioteca mostra os temas na nova ordem; o episódio sem tema aparece em **Sem tema** e toca normalmente; a ordem dos episódios dentro do tema também segue o painel (e o avanço automático do item 4.1 usa essa ordem).
  Observado: ______________________________________________

## 15. Fase 3: favoritos, temas e escuta

- [ ] **15.1 Favoritos em dois aparelhos.** Favorite um episódio no celular e abra o app em outro aparelho (ou no computador) com a mesma conta.
  Esperado: depois de recarregar, o episódio aparece em **Ouvir depois** no outro aparelho; desfavoritar vale nos dois.
  Observado: ______________________________________________
- [ ] **15.2 Marcar tema inteiro offline.** Sem rede, abra um tema e abra **Mais ações** e use **Marcar todos como ouvidos** (depois **não ouvidos**). Volte a conectar.
  Esperado: sem rede aparece o texto "na fila"; ao reconectar a fila é enviada e os episódios mostram o estado novo, também em outro aparelho.
  Observado: ______________________________________________
- [ ] **15.3 Episódio tocando fica protegido.** Com um episódio do tema tocando, marque o tema inteiro como ouvidos ou não ouvidos.
  Esperado: o episódio que está tocando não muda de estado nem perde a posição.
  Observado: ______________________________________________
- [ ] **15.4 RISCO iOS: velocidade por tema e avanço entre temas.** Defina velocidades diferentes em dois temas, toque o último episódio do primeiro com a tela bloqueada e deixe avançar para o outro tema.
  Esperado: a velocidade muda sozinha para a do novo tema, sem precisar tocar na tela.
  Observado: ______________________________________________
- [ ] **15.5 Usar em todos os temas.** Mude a velocidade de um tema e toque em **Usar em todos os temas**.
  Esperado: todos os temas passam a tocar nessa velocidade.
  Observado: ______________________________________________
- [ ] **15.6 Botão de atualizar e "Atualizado".** Toque no botão de atualizar no topo do app instalado.
  Esperado: aparece o aviso **Atualizado** e ele não fica escondido sob o notch/ilha dinâmica.
  Observado: ______________________________________________
- [ ] **15.7 Estatísticas com tela bloqueada e 1,5x.** Ouça 10 minutos a 1,5x com a tela bloqueada e abra **Sua escuta**.
  Esperado: conta cerca de 15 minutos de áudio (tempo de áudio, não de relógio).
  Observado: ______________________________________________
- [ ] **15.8 "Sua escuta" em 375 px.** Abra a tela em um aparelho estreito (ou janela de 375 px) com temas de nomes bem longos.
  Esperado: sem rolagem horizontal; nomes longos quebram ou são cortados com reticências sem empurrar os valores.
  Observado: ______________________________________________
- [ ] **15.9 Capa 1400 no feed.** Assine o feed no Apple Podcasts e no Pocket Casts, com uma capa de 1400 px no canal e um episódio sem capa própria dentro de um tema com capa.
  Esperado: o canal mostra a capa padrão; o episódio herda a capa do tema; as imagens carregam nos dois apps.
  Observado: ______________________________________________

## Resultado

- Itens com falha (número e resumo): ______________________________________________
- Pode usar no dia a dia? [ ] sim  [ ] com ressalvas  [ ] não

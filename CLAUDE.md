# Edyx — copie qualquer edit

## O que é
Web app (PWA no futuro) em português do Brasil, com público global. Fluxo:
1. Painel inicial: o usuário envia o edit de referência, os vídeos da série (episódios inteiros ou trechos),
   descreve o edit que quer (campo `brief`) e escolhe o formato (9:16, 4:5, 1:1, 16:9).
2. O app lê cortes e batidas da referência e monta a "receita" (slots com tempo, efeito, velocidade, transição, overlay, texto).
3. Os vídeos da série são cortados em cenas (`detectScenes`) e cada slot recebe uma cena diferente (`assignScenes`):
   o edit é o da referência, só a imagem muda. Sem repetir cena enquanto houver cena sobrando.
4. O usuário lapida numa timeline estilo CapCut (trocar cena, enquadrar arrastando no preview, efeitos, overlays)
   e exporta de 720p a 4K.

## Regras de arquitetura (não quebrar)
- Vídeos e clipes do usuário NUNCA sobem pro servidor. Análise, preview e export rodam no navegador.
- Render próprio em `<canvas>` (src/render/engine.ts). Sem Remotion e sem render em servidor.
- Overlays são desenhados por código (src/render/overlays.ts): sem arquivo e sem licença. Overlays em arquivo
  (WebM com alfa) podem entrar depois, hospedados no Bunny ou R2.
- Câmera lenta automática: `sourceTime()` reduz a velocidade quando a cena (até `clipEnd`) é mais curta que o slot.
- Enquadramento por slot (`frame`: x/y de -1 a 1 e zoom), aplicado no render; formato do quadro em `recipe.aspect`.
- Export quadro a quadro (src/render/exportFast.ts): Mediabunny lê os quadros direto dos arquivos (CanvasSink,
  um FrameReader por clipe andando pra frente) e escreve MP4 (CanvasSource H.264/HEVC/VP9/AV1 + AudioBufferSource
  AAC/Opus) com WebCodecs. Cada quadro sai em t = n/30 exato: nunca perde quadro nem sai do ritmo, em qualquer
  aparelho. O engine desenha com `frameOverride` (sem <video>). Sem WebCodecs: cai pro export em tempo real
  (MediaRecorder, exportVideo) e o modal diz qual foi usado.
- Slowed liso (src/render/interp.ts): interpolação por movimento. Mede o deslocamento por bloco (8 px) numa
  miniatura de 192 px (busca em 2 níveis + mediana) e monta o quadro do meio na GPU (WebGL2) movendo A pra frente
  e B pra trás e misturando. Vale pra todo trecho lento (`slot.smooth !== false`), no preview e no export.
  Sem WebGL2: mistura os 2 quadros.
- Nada de efeito inventado: a receita começa com efeito "none" e corte seco; só entra o que foi medido no vídeo,
  o que a IA leu na referência e o que a pessoa pediu no `brief` (src/brief.ts).
- Leitura da referência sem IA (src/analysis/reference.ts): zoom in/out (escalas), tremor (deslocamento que troca
  de direção), slowed (quadros repetidos num corte com movimento), preto e branco (saturação), flash (brilho).
- Sincronia: 4 "decks" (<video>) fixos servem o edit todo (corte i usa o deck i % 4, qualquer episódio); os próximos
  cortes ficam carregados e parados no quadro certo. Se o quadro do corte não estiver pronto, o relógio e a música
  seguram (no export a gravação pausa). No export a música toca pelo Web Audio (AudioBufferSourceNode), que volta
  na hora certa depois de uma espera; o <audio> atrasava e encurtava o vídeo.
- Efeitos e transições estilo After Effects/TikTok em src/render/fx.ts (listas, grupos, durações). Sutis com
  intensidade 1. Transições têm parte de saída (fim do corte) e de entrada (começo do próximo); empurrar e
  dissolver usam o último quadro do corte anterior (snap). Bordas espelhadas (motion tile) ao deslizar/girar.
- Leitura da referência também acha a passagem entre cortes quadro a quadro: flash branco/preto/duplo e
  whip (passar pro lado: imagem borrada numa direção + deslocamento).
- Textos: faixa própria na timeline (`recipe.texts: TextItem[]`, cada um com início, fim, conteúdo, animação e
  `TextStyle`: fonte Google, peso, tamanho, cor, contorno, sombra, caixa, x/y, alinhamento, giro, opacidade).
  `slot.text` antigo é convertido em `normalizeRecipe` (store). Desenho em `drawText` (engine). Texto selecionado
  pode ser arrastado no player.
- Textos da referência: OCR no navegador (src/analysis/text.ts, tesseract.js, por/eng em public/tesseract).
  Lê o vídeo a cada 0,25 s; acha as áreas com cara de texto (bordas verticais densas em faixas) e lê cada área
  duas vezes (só a cor da letra em preto no branco / cinza), fica a mais confiante. Junta as leituras no tempo
  (mesmo texto no mesmo lugar), detecta digitação, pop e fade, cor, contorno, peso e fonte aproximada; entrada e
  saída grudam no corte mais perto. Letra que cresce palavra por palavra vira um texto por etapa, no tempo exato.
  Filtro contra lixo (placa, cabelo, painel): entra no vídeo só texto firme (2+ leituras, confiança, palavra de
  verdade) ou com o mesmo jeito (lugar, tamanho, cor) das letras firmes do edit; o resto vai pra
  `recipe.textDrafts` ("ficaram de fora", na aba Texto, com Usar/Descartar). Nada é inventado.
  "sem texto"/"sem legenda" no brief desliga.
- Cena certa pra cada corte (src/analysis/match.ts): mede rosto (tamanho = tipo de plano), movimento em 1,2 s,
  brilho, saturação e cor nos cortes da referência (`slot.refFeat`) e nas cenas (`scene.features`); distribui por
  menor diferença (todos contra todos, sem repetir), cena escolhida à mão fica (`slot.manual`), par fraco ganha
  `slot.mismatch` (! na timeline). `distribute()` é o único jeito de distribuir cenas.
- Varredura de vídeo (`scanVideo`): toca acelerado (16x no computador, 6x no celular) com requestVideoFrameCallback;
  um vigia termina a leitura rápida se os quadros pararem de chegar e o resto é lido pulando (seek com limite de 3 s).
  Vídeos de leitura e os decks ficam num div invisível na página (`holder()`): celular não decodifica vídeo fora da página.
  `loadVideo` tem limite de 20 s e dá um play mudo rápido pra decodificar o 1º quadro no celular.
- Velocidade estilo CapCut (src/render/speed.ts): Normal (0,1x–4x) ou Curva (slowed suave, montagem, herói, bala,
  salto, flash in/out), normalizada pra média 1. `smooth` = câmera lenta suave: o engine guarda os 2 últimos quadros de cada deck (requestVideoFrameCallback) e mistura um no outro conforme o tempo avança (interpolação), em vez de repetir quadro.
- Cortes da referência refinados quadro a quadro (`refineCuts`) depois da leitura acelerada.
- Editor ÚNICO (src/components/MobileEditor.tsx, usado em qualquer tela; Editor.tsx só o chama): topo (voltar,
  nome, desfazer/refazer, tema no computador, ✦ IA, Exportar), player grande, barra de ferramentas que muda com a
  seleção (nada / corte / texto / overlay; até 6 botões, o resto em "Mais"; IA só no topo), timeline com faixas nomeadas. Cada ferramenta abre uma
  gaveta: no celular sobe de baixo; no computador (classe `wide`) abre fixa ao lado do player. Atalhos de teclado
  em `useShortcuts`. Desfazer/refazer só no topo (a timeline não repete).
- Botão de IA (src/command.ts, `runCommand`): pedido em português sobre o item selecionado (`currentTarget`) ou o
  edit todo. Regras no aparelho (trocar cena → `runFix`, igual à referência → `slot.orig`/`text.orig`, efeitos,
  transições com força `slot.trStrength`, slowed, P&B, texto: conteúdo, animação, fonte, cor, tamanho, lugar,
  duração; overlay: força, tirar). Não entendeu e a IA está ligada: o Claude só reescreve o pedido em comandos que
  as regras entendem (nunca mexe no edit direto). Tudo passa por `commit` (desfaz).
- Chat de edição (src/editChat.ts, `chatTurn`; gaveta ✦ IA quando `hasAI()`): manda a lista do edit, a conversa
  (8 últimas) e 2 imagens por instante (quadro da referência por `framesAt` + quadro do canvas do edit depois de
  `seekTo`) no corte selecionado/agulha e num "corte N" citado. A Claude responde {resposta, acoes}; `apply` valida
  cada ação (ids de efeito/transição/fonte, limites) e aplica num `commit` só; trocar_cena e comando vão depois.
  "Conferir com a referência" = rodada sem pedido. Conversa guardada por projeto (`chatMemory`). Teste com Claude
  falsa: scripts/ai_mock.py (page.route em api.anthropic.com).
- Letras pela IA (src/analysis/textAI.ts, `readTextsAI`): com IA ligada substitui o OCR (que vira reserva se falhar):
  quadros a cada 0,5 s (máx. 60, 384 px, lotes de 12), a Claude lista texto/x/y/altura/cor/contorno/peso/tipo de
  fonte; junta por texto+lugar no tempo, texto que cresce = 'type', senão 'pop'; bordas grudam no corte perto.
- IA dentro do Claude (artifact publicado): a página não acessa a internet (fetch direto pra api.anthropic.com dá
  "Failed to fetch"). Por isso `ask()` usa primeiro a capacidade `sample` do artifact (`claude.use('sample')`,
  declarada com `{sample: {images: true}}`): roda pela conta/plano do Claude de quem abre, pede permissão na 1ª vez,
  sem chave. Imagens acima de `limits().images.maxCount` são juntadas em folhas com rótulo "#N" (`sheets`).
  `viaClaude()` diz se está nesse modo; `onAIReady` liga `aiReady` no store. Teste: scripts/ai_sample.py.
  Com IA, a leitura continua com `scanFile` (cortes exatos) e os quadros pra IA vêm de `framesAt` a cada 0,25 s.
- `slot.orig` e `text.orig`: como saíram da leitura da referência (gravados no fim da análise e no OCR).
- `slot.trStrength`: força da transição (flash mais forte e dura √força mais).
- Overlays são blocos na faixa da timeline (`recipe.overlays`), com início e fim próprios (arrastar/esticar).
- IA (src/ai.ts): modo local com a chave do próprio usuário no localStorage, chamando a API da Anthropic direto
  do navegador (`anthropic-dangerous-direct-browser-access`). Só pra uso local/teste. No app publicado, trocar
  `ask()` por uma chamada à edge function do Supabase, com a chave no servidor.
- Servidor (próximas fases) = só Supabase (Auth, Postgres com RLS, Edge Functions) + Stripe (assinatura mensal,
  trimestral e anual). Chave da Claude API só em secret do Supabase.

- Tela de resultado (src/components/Result.tsx, screen 'review'): pelo ← do editor (a análise e os projetos abrem direto no editor).
  Player com comparação sincronizada (`compare`: lado a lado ou cortina; a referência segue o relógio do edit),
  resumo do que foi copiado, "Pra conferir" (cortes com `mismatch`, textos com `review`) e a linha do tempo lida
  da referência (mm:ss.mmm). O editor é só pra ajuste (botão Ajustar; no editor, "Ver resultado" volta).
  O botão Comparar também existe no player do editor. O canvas fica sempre no mesmo pai (o Engine guarda a ref).
- Quadros por segundo da referência (src/analysis/fps.ts, Mediabunny `computePacketStats`): vai pra `recipe.fps`,
  os cortes grudam na grade de quadros e o export sai nesse fps.
- Elenco (buildCast em match.ts): rostos com descritor (`facesIn`, refaz clareando se a cena for escura) em
  1–2 quadros de cada corte da referência e de cada cena; agrupa por pessoa (atribui < 0,47, junta grupos < 0,48)
  e grava `refFeat.people` / `features.people` e `recipe.people`. `castRule`: pode aparecer quem está na
  referência e nos vídeos (ou `recipe.cast`, escolhido na tela de resultado); se ninguém da referência está nos
  vídeos, a pessoa que mais aparece nos vídeos faz o papel da principal. Cena com outra pessoa sai da escolha.
  Sempre passar o recipe como 4º argumento de `distribute`.
- Corte achado quadro a quadro (src/analysis/align.ts, `alignSlots`, depois do `distribute`): ao cortar as cenas,
  `scanVideo` guarda uma miniatura cinza 64x36 de cada momento (`videoIndex`). Pra cada corte, o quadro do meio da
  referência é comparado (correlação, aguenta brilho/contraste) com todo o índice em vários recortes (zoom, posição,
  espelho, vídeo encaixado); nos 3 melhores momentos o Mediabunny decodifica a janela a 12 qps (recorte completo e
  depois fino) e, no vencedor, todos os quadros em volta (ajuste entre quadros). De 3 a 5 pontos do corte saem o
  instante exato e a reta tempo→vídeo: `clipOffset`, `speed` (slowed medido), curva, `frame` (zoom/posição/`flip`),
  zoom andando e `look` com `exact` (cor medida no mesmo quadro; vale sem ligar a opção). Aceita só correlação
  ≥ 0,75 (plano igual dá 0,85+). Corte curto (< 0,25 s de vídeo) usa a velocidade mediana dos cortes longos.
  Corte achado ganha `slot.aligned` e `manual`, e o `distribute` nunca troca (nem pela regra de elenco).
- Overlays medidos (src/analysis/overlayDetect.ts, só em cortes achados): referência x mesmo quadro do original
  recortado igual (`cropLike`), cor igualada por canal (ganho+deslocamento, 2 passadas sem o que destoa). Sobra
  larga e clara → light leak quente/frio (ou glow se acompanha o claro da imagem e está no meio); borda escurecida
  em relação ao meio (razão contra o original igualado) → vinheta; faixas pretas uniformes → letterbox; pontinhos
  claros que são pico na referência e caem em lugar liso do original → brilhos/brasas/poeira na luz (faixa com
  5+ manchas = letra, fica fora); riscos verticais → poeira e riscos. Grão: `grainLevel` em 2 quadros seguidos
  (quarto mais baixo dos blocos), comparado com o original. `overlaysFromSlots` junta cortes seguidos (atravessa
  corte não achado entre dois iguais, descarta corte único curto) em `recipe.overlays` com opacidade da força.
- Na comparação dos cortes só o miolo conta (`maskOf`: elipse de 88%), pra leak/vinheta não atrapalhar.
- Efeito/transição: `applyToCut` (Panels) aplica no corte selecionado ou no da agulha, fecha a gaveta no celular
  (evento `edyx:close-sheet`) e toca só aquele corte (`previewSpan`) pra pessoa ver.
- Texto no vídeo: `TextLayer` (Preview) mostra uma caixa por texto visível (vídeo parado), medida por `textBox`
  (engine). Tocar escolhe; arrastar move (gruda no meio com linha guia); bolinha do canto muda o tamanho; lápis ou
  toque duplo escreve direto; ✕ apaga. Tocar fora só tira a seleção. Painel de texto: estilos prontos, lugar
  (em cima/meio/embaixo), tamanho, cor, animação; o resto em "Mais opções".
- Aviso (Notice) numa linha só ("ver tudo" abre), pra não cobrir o vídeo.
- Leitura da referência quadro a quadro (`scanFile` em analyze.ts, Mediabunny): todos os quadros, um por um, em
  64x36 (com histograma). Cortes exatos e iguais em toda leitura; cai pro `scanVideo` (tocar acelerado) com IA
  ligada (guarda quadros) ou se o navegador não decodificar. `cutsWithin`: flash de luz pura que volta pra mesma
  imagem em até 0,25 s não é corte (vira keyframe de luz no rastreamento).
- Corte curtinho (≤ 0,25 s) não achado e liso na referência (branco/preto) vira `slot.flat` (cor pura medida);
  flash de transição entre dois cortes medidos (keys ou flat) vira corte seco (a luz já está nos quadros).
  Pedacinhos entre duas partes do mesmo plano (tempo do original contínuo) são juntados num corte só.
- Overlays dos cortes com keyframes são medidos no rastreamento (`overlaysIn` com o recorte exato do quadro, 2
  quadros; só vale o que aparece nos dois); o grão continua pela medida no tempo.
- Keyframes medidos (`trackCut` em align.ts, 2ª passada do `alignSlots`, depois de fechar a velocidade): pra cada
  quadro do corte achado, decodifica todo o trecho do original (Mediabunny, pirâmide base 512) e acha o recorte
  (cx, cy, hf, giro) com descida por coordenadas e comparação fina bilinear (`nccFine`), voltando ao recorte inicial
  se perder (tremor). Exposição: ref ≈ ganho·original + desloc. (`lumFit`; pega flash branco/preto dentro do
  corte). Desfoque/motion blur: testa candidatos no original até bater (`measureBlur`). RGB split: deslocamento
  vermelho×azul (`measureRgb`). Tempo do original por quadro (`key.s`): reta Theil–Sen pelos quadros com pico nítido
  (rampa = 2 retas se as metades diferem > 1,8x); só vale com 6+ pontos nítidos cobrindo metade do corte e perto da
  velocidade do corte ou do edit. `slot.keys` + `keysOn`; `recipe.refAr`. Engine: `keyAt` interpola; `sourceTime`
  usa `key.s`; desenho com o recorte medido (espelho → giro → escala), brilho(ganho) + branco somado (desloc.),
  blur, smear e RGB split. Flash de 1–3 quadros que virou "corte" é juntado de volta ao plano.
- Pilha de efeitos: `slot.fx: FxItem[]` (efeito, início/fim em segundos do corte, força) além de `slot.effect`.
  Engine soma tudo (`layers`, `fxI`). Painel Efeitos: tocar soma; lista com força, trecho e tirar (`FxStack`).
  Timeline tem faixa "Efeitos" (chips, "medido" tracejado, losango = transição).
- Corrigir com IA (src/fix.ts, `runFix`): procura de novo quadro a quadro (com `avoid` = lugares recusados) e, se
  não achar, pela semelhança; troca só a imagem (tempo, efeitos, transição e texto ficam). Botões no painel do
  corte, na barra do corte (celular) e em "Pra conferir".
- Comparação: `compare` 'off' | 'side' | 'wipe' | 'ref' (só referência, no mesmo tempo).
- Tema: escuro por padrão (identidade); claro só se a pessoa escolher.
- IA no servidor: supabase/functions/edyx-ai (Deno; JWT do Supabase, plano pago, créditos, cache SHA-256,
  modelo fixo, só JSON) + supabase/migrations/0001_edyx.sql (profiles, ai_cache, RLS). No app: VITE_EDYX_AI_URL
  liga o caminho do servidor em `ask()`; o token da sessão vem do login (fase 2, ainda não feito).
- Cor por corte: `slot.look` (brilho/contraste/saturação/temperatura) leva a cena pra cor do corte da referência
  (`lookFor` em match.ts, limites suaves); só vale com `recipe.matchColor === true` (desligado por padrão: escurecia). A cor medida (`look.exact`) vale sempre, menos com `matchColor === false`. Posição do rosto (`faceInfo`) entra no casamento.

- Som (src/analysis/audio.ts): `decodeAudio` (decodeAudioData, e se o navegador não abrir, Mediabunny AudioBufferSink)
  serve batidas, forma de onda, export e o player (se o <audio> falhar, toca pelo Web Audio). A trilha da referência
  fica ligada sempre que o arquivo tem áudio (`hasAudioTrack`), mesmo sem batida achada.
- Velocidade: leituras da referência (`readReferenceLocal`, `referenceFeatures`) decodificam os quadros que precisam
  numa passada em ordem (`framesAt`, em lotes de 10–12 cortes), sem seek de <video>. Com `scanFile` os cortes já
  são exatos e `refineCuts` é pulado. O mais lento que sobra é rosto por cena (rede neural; rápido com GPU).

- Ordem do edit no `alignSlots`: 1ª volta procura cada corte no vídeo todo (até 6 lugares, 1,5 s entre eles, para
  no primeiro com nota ≥ 0,88); 2ª volta procura os que faltaram também onde a ordem diz (logo depois do corte achado
  antes / logo antes do achado depois, janela maior) e aceita 0,68 ali. Teste: scripts/seqrun.py + seqvis.py
  (referência embaralhada com resposta conhecida, em /home/claude/seqtest).

- IA de imagem (src/analysis/clip.ts): MobileCLIP S0 (parte de visão, fp16, 23 MB) com onnxruntime-web (wasm,
  1 thread), arquivos em public/clip/*.gz.txt (base64 de gzip, abertos com DecompressionStream). `embed` dá 512
  números por imagem (quadrado 256 do meio, cores 0–1, sem normalizar; igual ao Python com 0,99). `refFeat.emb`
  (quadro do meio do corte) e `features.emb` (1º quadro da cena). `shotDistance` soma (1 − semelhança) × EMB_W (3);
  o "!" olha o custo sem isso e, à parte, semelhança < SIM_BAD (0,5). No `alignSlots`, as 2 cenas mais parecidas
  (≥ 0,55) viram lugares de busca com janela da cena toda. Sem a IA (falhou ao carregar), tudo segue como antes.
  Modelo veio de huggingface.co/Xenova/mobileclip_s0 (vision_model.onnx); a versão quantized é instável, não usar.

- Teste com vídeos reais da pessoa (/home/claude/real: ref.mp4 = edit de Maxton Hall do TikTok, cenas.mp4 = HEVC
  2560x1440 50 qps de outra série; cenas_h264.mp4 = cópia pra testar aqui). scripts/realrun.py mede etapas e imprime
  cortes/cenas/textos. Lições:
  - Cortes por forma (`shapeCorr` das miniaturas cinza em `cutsWithin`): luz passando não é corte; cena escura é.
  - `editEnd`: tira do fim a tela do TikTok/assinatura (escuro e parado, até 6 s).
  - `findRepeats` (`slot.repeatOf`): mesma duração (±2 quadros) + imagem parecida = trecho repetido; `distribute`
    e `alignSlots` só tratam os originais e `applyRepeats` copia cena/ponto.
  - Cenas lidas por decodificação (`scanByDecode`, Mediabunny, a cada step); sem abrir (HEVC sem suporte, largura 0)
    → erro claro pedindo H.264, nunca 1 cena só.
  - Outra série: `alignSlots` desiste depois de 6–8 cortes sem achar (`otherShow`); `recipe.otherShow` faz o elenco
    trocar casal por casal (ignora "mesma pessoa" entre atores parecidos) e refaz o `distribute`. Velocidade < 0,2
    com nota < 0,9 não vale como achado. Cena quase preta sem ninguém custa +1,5.
  - Vídeo que o navegador não abre (`opensHere` falso: largura 0 ou sem WebCodecs pro codec): converte sozinho pra
    H.264 720p ≤30 qps com ffmpeg.wasm (src/analysis/convert.ts; core single-thread em public/ffmpeg, .wasm em
    base64 de gzip; arquivo lido por WORKERFS) e segue com a cópia (guardada no projeto). 3,5 min de HEVC 1440p50
    levou ~11 min aqui (CPU lenta).
  - IA (readReference) também diz overlays e cor por corte (`AI_OVERLAYS`); textos com @perfil/TikTok/.aep saem.

- Formato "Igual à referência" (`aspect: 'ref'`, padrão): a proporção vem de `recipe.refAr` (`setRefRatio`, chamado
  na análise e em `normalizeRecipe`); `aspectRatio(aspect)` em types.ts é o único jeito de ler a proporção.
- Faixas pretas do próprio vídeo (`clip.box`, `contentBox` em analyze.ts): linhas/colunas da borda pretas em todos
  os quadros guardados; os quadros das cenas são recortados (rosto/cor/IA) e o engine enquadra só a área com imagem.
- Outra série (`alignSlots`): sem achado, olha só 3 lugares por corte e desiste depois de 4 cortes abaixo de 0,8
  (ou 6); o 1º achado precisa de 0,8. Teste real (ref 640x512 + HEVC 1440p 5 min): 8 min → ~3,6 min.
- Elenco (`buildCast`): agrupa pela distância média até os rostos do grupo (não pelo rosto médio, que juntava
  pessoas diferentes); referência e cenas agrupadas à parte (ref 0,56, cenas 0,5, entre as duas só < 0,45).
  `castRule` (outra série): 2ª pessoa da referência só se aparece junto com a 1ª num corte ou tem rosto bem
  diferente (> 0,62); o dublê é, entre os principais dos vídeos (60% das cenas do 1º), o de rosto mais parecido;
  pedaços do mesmo rosto fazem o papel do mais parecido; `main` = dublê principal (corte sem rosto prefere ele).
- Letras (text.ts): `keyColor` acha a cor da letra (cor viva entre os 15% mais claros das áreas de texto, a que
  aparece em mais quadros); cada área é lida de 3 jeitos (claros, cinza, só a cor da letra) e fica a mais
  confiante. Brilho (glow) = pixels da mesma cor mais escuros em volta → `shadow`. Fonte padrão Arimo (= Arial).
  Leituras da mesma frase não são emendadas (fica a mais confiante); leitura parecida logo depois de uma frase
  (letra sumindo) é a mesma frase. Fonte, peso, cor, brilho e tamanho iguais pra todas as letras com o jeito do edit.
  Com a cor da letra, `findTextBoxes` também usa a borda da cor (letra amarela em fundo claro). 4ª leitura `thin`:
  traço fino mais claro que a volta (abertura morfológica), `clearEdges` tira o que encosta em cima/embaixo e
  `keepLetters` deixa só a linha de letras. 2ª passada: lê a faixa inteira da letra (y mediano das leituras) em todo
  quadro e troca a leitura se for tão boa ou mais completa. Etapas da letra crescendo: frase final = a mais
  completa do fim; cada leitura vira o começo dela (aceita 1 letra errada) e leva a mesma escrita da final.
  Leitura que é só o fim da frase de antes (`fuzzyIn`) é ela ainda. OCR ~52 s (antes 31 s).
- Letra da música com um lugar só (x/y medianos; antes "pulava" entre etapas) e `style.stretch` (largura medida:
  caixa lida largura÷altura contra a mesma frase na fonte; 0,8 ≈ Arial Narrow; engine escala na horizontal).
  Tamanho pela altura da tinta. Brilho (sombra da cor da letra) sem deslocar e desenhado 2x.
- Edit de um ator só (`castRule.solo`): só entram cenas com o personagem principal; cena longa dá vários cortes
  (`slot.win` = trecho, começa perto do início da cena, onde ela foi medida). Cena mais curta que o corte, com a
  referência sem slowed nele, custa +4 (era o que deixava corte lento). `keepMainOnly` (depois do alinhamento)
  decodifica 2 quadros de cada trecho e confere o rosto; trecho sem ele ou com outra pessoa dos vídeos vai pra `bad`
  e as cenas são escolhidas de novo (até 3x).
- Letra quadro a quadro (`lyricByFrame` em text.ts, depois do OCR): largura da tinta da cor da letra na faixa
  dela em todo quadro (480 px, 30 qps). Largura parada = etapa; encolheu/sumiu = frase nova; pedacinho ≤ 5 quadros
  entre larguras iguais = fundo. Etapa longa com 2 leituras diferentes ("on" → "his", mesma largura) é cortada
  onde o perfil de tinta muda. Leituras feitas na hora (sem guardar quadro). Texto da frase: leitura antiga boa
  fica; a nova entra se a antiga é ruim ou se completa com palavra; largura conferida com a proporção típica do
  edit. Etapa = começo da frase lido (ou pela largura); hífen se o edit usa ("all rea-"). Tempo no quadro exato.
- Cadência da referência: medir quadros repetidos com `framesAt` em t = k/30 dá repetição falsa (arredonda);
  use `scanFile` (todos os quadros) ou t = (k+0,5)/fps. Slowed liso (interpolado) de outra série não dá pra medir
  a velocidade; "slowed" na descrição (`readBrief`) vale antes do `distribute` (StartScreen e applyBrief).
- `recipe.badWins`: trechos recusados pelo `keepMainOnly`; todo `distribute` sem `bad` usa eles.
- Rosto: caixa ≥ 80% da altura do quadro é engano (imagem borrada). `castRule.solo` (edit de um ator só): cena
  sem ninguém custa +0,6 em corte sem rosto achado; 2ª pessoa da referência só se aparece junto com a 1ª ou rosto
  > 0,75 de distância.

## Projetos e celular
- Projetos salvos sozinhos (src/projects.ts): edit no IndexedDB ('edyx' → projects), vídeos no OPFS
  (navigator.storage.getDirectory, pasta edyx/<projeto>) ou, sem createWritable (Safari), no IndexedDB ('files').
  `keepFile(url, file)` liga cada blob: URL ao arquivo; autosave com debounce a cada mudança no editor.
  Tela inicial = Projects.tsx (novo projeto, abrir, renomear, duplicar, apagar).
- Celular (≤900px ou toque): MobileEditor.tsx no estilo CapCut mobile: player, timeline, barra de ferramentas embaixo;
  cada ferramenta abre uma gaveta (bottom sheet) com o painel; com corte selecionado a barra vira ferramentas do corte.

- Timeline no celular: agulha fixa no meio, a timeline anda por baixo (sobras de meia tela nos dois lados pra
  chegar em 00:00 e no fim). Arraste, embalo e pinça feitos à mão com pointer events (touch-action: none):
  a rolagem nativa do navegador não funcionava por cima dos clipes. Toque rápido seleciona; alça do corte
  selecionado apara; overlay/texto selecionado se arrasta.
- Zoom indesejado no iPhone: campos com letra < 16px davam zoom ao tocar; agora todo campo tem 16px no toque,
  `touch-action: manipulation` (sem zoom de toque duplo; pinça continua), viewport com viewport-fit=cover.
- Faixa de áudio com forma de onda (decodifica uma vez) e batidas; volume da trilha em `recipe.volume`.
- Export: prefere MP4 H.264; confere o arquivo pronto (abre, lê tamanho e duração) e mostra codec, resolução,
  duração e MB; erro de gravação ou arquivo vazio vira mensagem, nunca "pronto" falso.

## Publicação e celular
- `base: './'` e `server.host: true` no vite.config.ts: abre de qualquer endereço e, no `npm run dev`, pelo Wi-Fi.
- Demo publicada como artifact de vários arquivos (dist inteiro). Arquivos binários sem extensão servida ficam em
  base64: public/models/*.bin.txt (carregados com loadFromWeightMap em faces.ts) e public/tesseract/*.gz.txt
  (o worker public/tesseract/edyx-worker.js decodifica; createWorker com workerBlobURL: false).

## Stack
Vite + React 18 + TypeScript + Zustand. CSS puro com variáveis (src/styles.css). Fonte Sora.
`npm run dev` · `npm run build` · `npm run build:single` (um único index.html, usado na demo).

## Tema claro/escuro
`data-theme="dark" | "light"` no `<html>`; tokens em src/styles.css. Nunca usar cor fixa em componente.
Destaque: `#A3FF12` no escuro, `#5B21B6` no claro.

## Logo
"edyx" em Sora 800, cortado ao meio (A2 · Corte suave): metade de baixo deslocada 0.03em, linha de destaque
exatamente na dobra (top: 50%). Componente: src/components/Logo.tsx (`animate` = letras se juntam e o corte acontece).

## Estrutura
- src/types.ts: Slot, Recipe, Clip, AudioSource
- src/store.ts: estado global + desfazer/refazer (commit)
- src/analysis/analyze.ts: detectCuts, detectBeats, buildRecipe, recipeFromBpm, readClip, detectScenes, assignScenes, placeScene
- src/render/engine.ts: Engine (preview), sourceTime, exportVideo
- src/render/overlays.ts: biblioteca de overlays com busca e categorias
- src/components/: StartScreen (painel inicial), Editor, Preview (arrastar = enquadrar), Panels (Cenas, Overlays, Efeitos, Texto, Áudio), Inspector, Timeline, ExportModal

## Próximas fases
1. Mover a IA (já funciona em modo local: `matchScenes` e `readReference`) pra edge function do Supabase,
   com cache por SHA-256 e limite por plano.
2. Login e assinatura (Supabase + Stripe), export 1080p e IA só no pago
3. Export rápido com WebCodecs + Mediabunny
4. PWA (vite-plugin-pwa) e depois TWA na Play Store

## Como trabalhar
- Uma fase por vez; rodar `npm run build` antes de terminar e testar no Chrome.
- Textos da interface em português do Brasil.
- Antes de instalar uma lib nova, explicar por quê.

- Slowed padrão: sem pedido na descrição, todo corte não achado quadro a quadro sai 0,5x liso (interpolado), como
  nos edits de TikTok; corte achado usa a velocidade medida. "sem slowed"/"velocidade normal" no brief desliga.
- Transição medida: whip só vale se há borrão dos dois lados do corte (câmera que já anda borrada no plano não é
  transição); flash guarda quantos quadros de luz tem (`slot.trDur`), e o engine usa essa duração.
- Escolha de cena: cena repetida custa +2,5 (só depois de usar as novas), nunca no corte do lado; 2º uso de uma
  cena pula 1/3 dela pra frente; o trecho medido usa a duração × velocidade (slowed usa menos vídeo).
- Letra que passa por flash/fundo claro: a leitura no vão (a cada 3 quadros) estica a frase. Apóstrofo lido
  com confiança vale pra mesma palavra sem ele ("Its" → "It's"); letra solta no fim ("his am é") sai.
- Timeline: alturas das faixas em variáveis (--h-video etc.), nomes não encolhem, faixas menores no celular.
- Som: se o <audio> recusar tocar, o player toca pelo Web Audio.
- Prévia lisa (src/render/smoothPreview.ts): com o edit parado de mudar ~1 s, ele é renderizado quadro a quadro
  (`exportFast` com lado menor 540, igual ao export) e o play toca esse vídeo pronto, mostrado por cima do canvas
  (`.smooth-video`, fixo no `contentRect` do canvas; copiar pro canvas caía pra ~8 qps). Chip "prévia lisa N%"/"liso"
  no player. Edit mudou = player ao vivo até a prévia nova. `holdSmooth` segura a prévia durante a leitura das letras.
- Play sem travar: Timeline e Preview não assinam `time` tocando (rolagem/agulha por `useStore.subscribe`, `TimeLabel`).
- Canvas deitado no editor: `object-fit: contain` no espaço do player (antes passava por baixo do topo).
- Cor do edit todo (`withGlobalLook` no fim de todo `distribute`): mediana da referência × das cenas escolhidas
  (brilho até 1,45, saturação, contraste, quente/frio) em todo corte sem cor medida; `look.global` vale sem a opção.
- OCR: cada leitura tem limite de 20 s; 3 estouros = leitor parado, o resto termina com o que já foi lido.
- Timeline no celular começa com ~6 s na tela (clipes e letras legíveis).
- Transições estilo After Effects lidas na referência (`boundaryWarp` em reference.ts, 9 quadros em volta do corte
  + 8 depois): zoom in/out pelo corte (escala ≥ 5% por quadro) e giro (≥ 3,5°/quadro) só valem se aparecem dos
  DOIS lados do corte (câmera andando num plano só não é transição); dissolver = quadros depois do corte explicados
  pela mistura α·antes + (1−α)·depois com α caindo, 1º quadro ainda parecido com o de antes (correlação > 0,35).
- Overlays só pela referência (src/analysis/refOverlays.ts, `readRefOverlays`, sem precisar achar o corte):
  vinheta (cantos/meio < 0,5 na mediana e < 0,62 em 80% dos cortes) e grão (`grainLevel` mediano > 1,4 a 320 px).
  Light leak NÃO é lido assim (não se separa da luz da cena sem o original); fica pelo corte achado.
  Teste de resposta conhecida: exportar o próprio edit com zoom_thru/spin/dissolve/zoom_back + vinheta/grão/leak e
  ler de volta (4/4 transições, vinheta e grão); ref.mp4 real continua só com os 2 flashes, sem overlay.
- Movimento de câmera da referência (src/analysis/refCamera.ts, `readRefCamera`; `slot.cam: CamKey[]`, `camOn`):
  em cada corte, todo quadro da referência (96 px) contra o seguinte: deslocamento/escala/giro da imagem inteira
  que melhor leva um no outro (busca grossa + fina; só vale se explica ≥ 5% melhor que parado). Soma no corte,
  média de 3 quadros, centraliza, limita (±18%, zoom 0,8–1,4, giro ±12°) e já embute o zoom que esconde a borda.
  Engine aplica em corte sem keyframes medidos, aproximando em volta do rosto da cena (`slot.anchor`, do
  `features.fx/fy`) sem passar da borda. Corte com câmera perde o zoom/tremor aproximado (`effect`).
  Timeline mostra "câmera"; painel do corte liga/desliga. Teste real: movimento médio por quadro 1,1 → 4,2
  (referência 8,8 com ruído do TikTok); corte e repetição dão o mesmo caminho.
- Trecho da cena (`windowOf` em match.ts): o momento que mais mexe (`motionTrack`, pelo `videoIndex`), longe
  (≥ 1,2 s) dos trechos já usados da mesma cena; trecho parado em corte que mexe na referência custa até 0,8.
  `slot.win` = início do trecho (0,1 s), chave de `badWins`.
- Elenco nas cenas: depois do agrupamento rosto a rosto, junta grupos pelo rosto médio (< 0,42, sem ficar no meio
  de dois) e cada rosto vai pro grupo de 3+ cenas de rosto médio mais perto (< 0,5 e 0,08 de folga). No escuro o
  loiro virava o de bigode/a moça: personagem de 14 → 20 cenas, 20 cortes sem repetir cena. Edit de um ator só:
  cena dele com outra pessoa junto entra (custa 1, não 3).
- Editor sem travar: a prévia lisa roda no mesmo processo da tela; `exportFast` chama `signal.gate` a cada quadro
  e a prévia cede a vez (setTimeout 0) e espera enquanto a pessoa mexe (toque/tecla/rolagem nos últimos 1,5 s) ou
  o player toca. Travadas > 150 ms durante a prévia: 30 → 3 em 20 s.
- Tocar num item da faixa Efeitos abre a gaveta dele (evento `edyx:open-sheet`): efeito → Efeitos, "câmera"/
  "medido" → corte (adjust), losango → Transições.
- Movimento de câmera da referência fica DESLIGADO por padrão (`camOn === true` liga, no painel do corte): sozinho
  parecia um balanço que a referência não tem. A análise guarda o caminho e não mexe no `effect` medido.
- Voltar (src/back.ts): entrada a mais no histórico; botão voltar do celular/navegador fecha a gaveta aberta,
  depois editor → projetos, resultado → editor, novo projeto → projetos. ← do editor = projetos; "Resultado" é
  uma ferramenta da barra; ← do resultado = editor.
- Tela de espera da análise (src/components/Analyzing.tsx + src/analysis/feed.ts): mostra o trabalho acontecendo:
  faixa com os cortes da referência (miniatura do meio, largura = duração) e, embaixo, a cena escolhida de cada
  corte entrando (`showPlaced` depois de cada `distribute`/alinhamento); grade das cenas aparecendo conforme o
  `detectScenes` corta (1º quadro guardado de cada plano, via `onFrame` do `scanByDecode`); régua do vídeo sendo
  lido/convertido. Só tempo decorrido (previsão de quanto falta enganava: etapas com ritmos diferentes).
- Letras lidas DENTRO da análise (tela de espera, depois de escolher as cenas; em paralelo com o corte das cenas as
  duas disputavam o processador e as letras quase não andavam): `readTexts` → `waitTexts` → `textsForEdit`; o editor
  já abre com elas. OCR tira os quadros por Mediabunny (`openFrames`, quadro exato; <video> só se não decodificar).
  Limite de 20 s por leitura conta do começo dela (fila própria, uma por leitor): antes contava da entrada na fila,
  leitura esperando a vez virava "travou" e depois de 3 o resto do vídeo era descartado (letras paravam em 15 s).
  Leitura do movimento de câmera pulada na análise (desligado e lento; `EDYX_CAM` no localStorage lê).
- Borrão de movimento da referência (src/analysis/refBlur.ts, `slot.refBlur`, `blurOn`): força das bordas em 4
  direções em 3 quadros do corte; uma direção < 45% da mais forte e < 60% do normal do edit em 2+ quadros = borrão
  (ex.: abertura com a pessoa correndo). Engine usa o `smear` (agora média exata de até 32 cópias, sem imagem dupla).
- Letra de música = uma frase pra editar (src/lyrics.ts): `lyricGroup` acha as etapas (cada uma começo da próxima,
  mesma altura, ≤ 0,5 s entre elas); `updateText` com texto novo reescreve todas (`rewriteLyric`: mesmo número de
  palavras e o pedaço de palavra com hífen) e estilo/lugar valem pra todas. Painel Texto: texto escolhido abre o
  editor NO TOPO (lista dos textos recolhida em "Todos os textos"); escrever no vídeo edita a frase inteira.
  Caixa do texto no vídeo tem mínimo de 120x48 px (botões não cobrem letra pequena).
- Player: quadro que ainda não chegou (pular no HEVC 2560 demora) mostra a última imagem (`lastGood`), não cinza.
- Escolha de cena: corte da referência sem rosto achado num edit de closes (mediana dos rostos > 0,3) prefere a
  cena com o rosto mais fechado (`refTypicalFace`). Elenco: rosto vai pro principal com distância < 0,53 e folga
  0,04 (antes 0,5 e 0,08 deixavam de fora o close do loiro e ele com a moça).
- Projetos sumindo: cada projeto guardava a própria cópia do vídeo (395 MB do episódio em 2560); poucos projetos
  enchiam o espaço do navegador (3,2 GB, sem `persist`) e ele apagava TUDO do Edyx. Agora os vídeos ficam em
  edyx/shared (OPFS, ou IndexedDB 'shared/<sig>'), uma vez só pra todos os projetos (`sigOf` = tamanho + SHA-256 do
  1º e do último MB); `data.files` liga chave → assinatura. O projeto é gravado ANTES dos vídeos (aparece na lista
  na hora); vídeo que não cabe vira aviso "Sem espaço…". Apagar varre o que ninguém usa (`sweepShared`); duplicar
  não copia. Projeto do jeito antigo migra pro compartilhado no próximo salvamento (e a cópia própria sai).
- Navegador que só guarda os dados por enquanto (janela anônima, navegador embutido em outro app; o painel do
  Claude tem cota de 3,2 GB e `persist` negado): `storageRisk()` (sem persist e cota < 8 GB) mostra aviso na tela
  de projetos pra abrir no Chrome/Edge/Safari normal.
- Timeline no celular (e janela estreita com mouse, que antes não arrastava nada): arrastar anda a timeline;
  segurar um clipe ~0,4 s levanta ele (`.slot.lifted`, vibra) e soltar em outro troca as cenas (`swapScenes`;
  perto da borda a timeline anda). 1º dedo de um toque novo zera o estado (um "soltar" perdido deixava dedo
  fantasma e a timeline parava de responder).
- Gaveta aberta no celular: player menor, timeline continua visível (24dvh) e o painel fica embaixo (40dvh), como
  no CapCut; antes a timeline sumia e não dava pra mexer nos clipes com o painel aberto.
- Repetição refeita depois do `alignSlots` (`findRepeats` com os cortes finais): a 1ª busca roda antes do ajuste
  quadro a quadro e deixava cortes novos marcados como "repetição" de outro (copiavam a cena: 7 cortes repetidos).
  Corte que deixou de ser repetição perde `aligned`/`keys` copiados e ganha cena nova (`distribute` 'manual').
- `cutsWithin`: "flash que volta pra mesma imagem" exige a forma voltar também (`shapeCorr` > 0,8). Em cena escura
  (tudo < 0,1) o corte de verdade parecia flash e a cena ficava com 2 planos (loiro → bigode no meio do corte).
- Abrir clipe (src/components/ClipViewer.tsx, gaveta 'clip', ferramenta "Abrir clipe" do corte): a cena inteira em
  até 30 quadros (`framesAt`), trecho usado marcado; tocar num quadro faz o corte começar ali (`manual`).
- Letra da música colada (src/lyricsOverlay.ts, `placeLyrics`, "♪ Letra da música" no painel Texto): uma frase por
  linha. Com letra na referência, cada linha toma o lugar de uma frase dela (`rewriteLyric`, etapas só andam pra
  frente, `forward`); frase da referência que sobra sai. Sem letra: linhas espalhadas pelo edit terminando em corte,
  palavra por palavra (`LYRIC_STYLE`: Arimo estreita amarela com brilho).
- Player ao vivo não segura mais a música quando o quadro atrasa (`holdForFrames` só no export em tempo real): parar
  e voltar o <audio> a cada atraso repetia pedacinhos do som. A imagem mostra o último quadro bom (`lastGood`).
- Faixa de áudio da timeline: tocar abre a gaveta Áudio (trilha, volume); timeline no celular com até 42dvh (a
  faixa de áudio ficava cortada embaixo).
- Fechamento do edit: `editEnd` mantém a tela preta curta (≤ 1,5 s, às vezes com 1 quadro de flash antes) logo antes
  da tela final do TikTok; corte da referência todo preto vira `slot.flat = '#000000'` no fim da análise.
  ref.mp4: último plano → flash branco de 1 quadro → 0,53 s de preto (24,90–25,43) → logo do TikTok.
- Centralizar rostos (src/centerFaces.ts, ferramenta "Centralizar rostos"): maior rosto no meio do trecho de cada
  corte (`framesAt` + `faceInfo` na área com imagem) → `frameFor` (posição e zoom até 1,35). Um `commit` só.
- Textos num projeto novo com tela preta (`textsToBlackProject` em projects.ts, painel Texto): 1 corte `flat`
  preto, os mesmos textos e a mesma música; exportado serve de overlay (mistura "Tela"/Screen).
- Cópia leve pra editar (src/proxy.ts, como o proxy do CapCut): vídeo com lado > 1280 vira 540p H.264 com
  quadro-chave a cada 0,5 s (Mediabunny `Conversion`, WebCodecs), guardado em edyx/shared como `<sig>.p540`
  (`sweepShared` mantém enquanto o vídeo é usado). Player (`playUrl` nos decks) e prévia lisa (`proxyBlob` no
  `exportFast` com `short`) usam a cópia; o export usa o original. Pular entre cortes: 0,5–3,5 s → 16–71 ms.
  HEVC 2560 de 5 min: 2,6 min pra fazer (a prévia lisa espera: as duas juntas disputavam o processador).
- Contas (src/account.ts, Supabase Auth email+senha; sem VITE_SUPABASE_URL/ANON_KEY em .env.local tudo fica só no
  aparelho). Projeto vai pra tabela `projects` (só o edit; sem `frames`/`aiFrame` das cenas) 4 s depois da última
  mudança; a lista junta os da conta (`cloud`: 'synced'/'only') e sobe os que só estão no aparelho. Projeto só na
  conta abre trazendo o edit; vídeos que faltam: "Reconectar vídeos" no menu (`relinkVideos` reconhece pelo `sigOf`).
  Migração supabase/migrations/0002_contas_projetos_admin.sql: `profiles.email/is_admin/last_seen`, admin =
  lukacaldass@gmail.com (no gatilho de cadastro), `is_admin()`, RLS de projects (dono; admin lê/apaga),
  `admin_stats()` e `admin_users()`.
- Menu hambúrguer (src/components/Menu.tsx, `MenuButton` no topo de Projetos, editor e admin): projetos, novo,
  reconectar vídeos, tema, painel admin (só admin), entrar/sair (`LoginModal`; evento `edyx:login`).
- Painel admin (src/components/Admin.tsx, screen 'admin'): números (contas, pagantes, projetos, ativas/novas em
  7 dias) e lista de contas com plano, créditos e projetos; mudar plano/créditos (o banco confere `is_admin()`).
- Som estilo CapCut (src/render/sound.ts, `recipe.sound: SoundFx` + `recipe.volume` 0–2): fade in/out, velocidade
  0,5–2x sem manter o tom (slowed = mais grave), reverb (impulso de ruído gerado), início da música. `renderTrack`
  monta a trilha do edit inteira (OfflineAudioContext, cache) e é o MESMO som no player, na prévia lisa e nos dois
  exports. Engine: `soundIsPlain` → <audio>; senão `syncSound` toca o buffer montado (`webAudio.baked`, mudo enquanto
  monta a 1ª vez). Painel Áudio: prontos (Slowed + reverb, Slowed, Sped up, entrada/saída suaves), controles com
  valor, desfazer ao soltar. A forma de onda da timeline mostra início, velocidade, volume e fades.
- Keyframes do usuário (losango ◆, src/keyframes.ts + src/render/userKeys.ts): `slot.kf: UserKey[]` (t em s do corte,
  zoom, x/y, giro, opacidade), interpolação suave; engine multiplica/soma por cima do enquadramento. Botão ◇ na
  barra do player (corte escolhido) põe/tira na agulha; mexer num controle da gaveta "Animar ◆" (KeyPanel) cria o
  losango ali. Movimentos prontos (zoom in/out, rápido, ir pros lados, girar, aparecer, sumir). Losangos na timeline.
- Desfazer de controle deslizante: `live(fn)` durante o arraste + `liveEnd()` ao soltar = um passo só (antes o
  `commit` no fim gravava um passo vazio).
- Sobreposição (src/layers.ts, `recipe.layers: Layer[]`): vídeo ou foto por cima do edit (ferramenta "Sobreposição"),
  com início/fim, posição, tamanho, giro, opacidade, mistura (Tela, Multiplicar…), keyframes e "começar o vídeo em".
  Faixa "Sobrepos." na timeline (arrastar/esticar), caixa no player (arrastar move, bolinha muda tamanho, ✕ apaga),
  arquivo guardado como `layer:<id>` no projeto; export lê com um FrameReader por vídeo (`eng.layerFrames`).
- Editor estilo CapCut: topo = ☰, ←, nome, Comparar, IA, Exportar; barra do player = tempo, play no meio, ◇,
  desfazer/refazer; chips da prévia por cima do vídeo; formato virou ferramenta ("Formato"); barra de ferramentas
  com "‹ Corte N" pra sair da seleção e rótulos numa linha. Gaveta IA: botão de comparar com a referência e
  "Pra lapidar" (cortes com !, um toque vai até ele; "Trocar essas cenas com IA"). Comparar mostra os modos
  (lado a lado / cortina / só referência) por cima do player. Corrigido: lado do Edyx vazio no "lado a lado" no celular.
- Site no ar (Cloudflare Pages e Vercel, build `npm run build`, saída `dist`, Node 22 em .nvmrc): nenhum arquivo
  passa de 25 MB (limite da Cloudflare): o modelo da IA de imagem fica em public/clip/vision.onnx.gz.1.txt + .2.txt
  (texto base64 cortado; `unpack` junta as partes). Cache em public/_headers (Cloudflare) e vercel.json.
  .env.production (commitado) tem a URL e a chave anon do Supabase (pública por natureza, protegida pelo RLS);
  nunca pôr chave secreta nele. Domínio novo precisa entrar no Supabase (Site URL e Redirect URLs).
- Letra pelo som (src/analysis/hearLyrics.ts + whisperWorker.ts; lib @huggingface/transformers): Whisper no aparelho,
  num Worker, com tempo por palavra (`return_timestamps: 'word'`, modelos onnx-community/whisper-*_timestamped baixados
  do Hugging Face na 1ª vez e guardados pelo navegador; WebGPU se houver, senão wasm 1 thread). `earSize`: computador
  usa o small (~250 MB, acerta letra cantada: "his lucky charm"), celular o base (~80 MB, erra mais). Som em 16 kHz
  mono por OfflineAudioContext; o som nunca sai do aparelho. `fixLyricsByEar`: em cada frase de letra lida na tela,
  o trecho ouvido mais parecido (±1 palavra, semelhança ≥ 0,6; 0,45 se a frase tem `review`) reescreve a escrita
  (`rewriteLyric`), o tempo continua o medido nos quadros. Roda sozinho na análise (até 2 min; falhou = fica a lida).
  `lyricsFromWords`: sem letra na referência, cada palavra entra no tempo do canto (frase fecha com pausa > 0,6 s,
  pontuação ou 7 palavras), tempo do edit = (tempo do som − início) ÷ velocidade do painel Áudio. Botão "♪ Ouvir a
  letra da música" / "♪ Corrigir a letra ouvindo a música" no painel Texto (a letra ouvida também vai pra caixa
  "Colar a letra"). ref.mp4: 31 palavras em ~8 s de escuta (small, computador).
- Editor no celular (classe sem `wide`), refeito no jeito do CapCut: topo só ←, nome, IA e Exportar (☰ e Comparar só
  no computador); botão "⇆ Referência" no canto de baixo do player; chips de prévia só "liso". Timeline sem a coluna
  de nomes e sem a barra de botões (dividir/apagar estão nas ferramentas do corte; zoom por pinça), clipes de 62 px e
  só as faixas com conteúdo (`showFx`/`showOv`/`showTx`; vídeo e áudio sempre). Player: tocar toca/pausa; arrastar
  só enquadra o corte que está ESCOLHIDO (antes qualquer toque escolhia e um arrastinho mexia no enquadramento).
  Prévia lisa no celular: 360 px e espera 3 s parado (a 540 a cada mudança esquentava o iPhone e travava o toque).
- Vídeos da pessoa baixados do TikTok/Reels: a tela final do app (logo/@perfil) não vira cena (`editEnd` também nas
  cenas, em `detectScenes`). Antes o logo do TikTok aparecia como imagem de corte.
- Transições lidas (reference.ts): quadro bem mais escuro colado no corte (< metade da mediana) = flash preto (antes o
  escuro borrado virava "giro" falso); 2+ quadros borrados seguidos encostados no corte, dos dois lados = desfoque
  (`blur`). Marca d'água do TikTok lida torta ("TKTok", "J TikTok") sai dos textos e das sobras.
- IA do servidor: o token da sessão do Supabase vai pro localStorage `edyx-session-token` (account.ts) e `ask()` manda
  no Authorization. Edge function usa Sonnet 5.5; admin (`is_admin`) usa sem plano e sem gastar crédito. Só pôr
  VITE_EDYX_AI_URL no .env.production DEPOIS do deploy da função e do secret ANTHROPIC_API_KEY.
- Transições pela IA (src/analysis/transAI.ts, `readTransitionsAI`, só com IA ligada, na análise depois da leitura
  local): pra cada corte uma tira de 8 quadros seguidos (4 antes A4..A1, 4 depois B1..B4, linha vermelha no corte),
  6 passagens por chamada; a Claude escolhe entre as transições do fx.ts com descrição estilo After Effects. Vale mais
  que a leitura por números, menos quando diz "cut" e um flash foi medido. `applyBrief` não mexe mais na transição
  (3 quadros soltos não mostram o corte). ref2 (Finnick): IA viu whip, escurecidos, dissolver, desfoque e 8 glitches
  (cor magenta/ciano e RGB borrado: conferido nos quadros), que a leitura por números não separava.
- Sem efeito/overlay chutado: `applyBrief` não aplica mais o efeito nem os overlays que a IA via em 3 quadros soltos
  (punha glitch/RGB/desfoque, VHS e bokeh que a referência não tinha); efeito e overlay = só o medido no vídeo;
  transição = `readTransitionsAI`. Da leitura de 3 quadros só ficam slowed e cor.
- `alignSlots`: velocidade > 2,2 com nota < 0,9 também não vale (outra série "achava" plano parecido corrido 3,5x).
- Descrição que escolhe pessoa ("só o homem sem bigode"): corte preso (achado/manual) numa cena que a IA tirou volta
  pra escolha (perde `aligned`/`keys`). Teste: ref2 (Finnick) + honey cenas 2 (outra série): 20/20 cortes com ele.
- OBJETIVO (pedido da pessoa, 2026-12-19): o Edyx copia só o ESTILO da referência (tempo dos cortes, slowed,
  transições, efeitos, letras) nas cenas dos vídeos DELA. Não procura a mesma cena da referência: `alignSlots` só roda
  com `EDYX_ALIGN` no localStorage (teste). Cena boa = tipo de plano do corte + rosto perto do meio (`fx/fy`) + boca
  fechada (`features.mouth`, lábios de dentro 62–66 dos 68 pontos ÷ altura do rosto; > 0,06 custa até 0,9), sem
  repetir; IA de imagem (`EMB_W`) caiu de 3 pra 1 (só clima, não "mesma cena").
- Transições medidas (src/analysis/transitions.ts, `readTransitions`, na análise):
  1. TransNetV2 (src/analysis/transnet.ts; MIT, ONNX de huggingface.co/elya5/transnetv2, 31 MB, em
     public/transnet/transnet.onnx.gz.{0,1}.txt; mesmo onnxruntime-web da IA de imagem via `ortModule()` em clip.ts).
     Entrada [1,100,27,48,3] RGB 0–255; saídas já em 0–1 (sigmoide na exportação): "534" = quadro da troca,
     "535" = todos os quadros da transição. Janelas de 100, passo 50, miolo 25..75. ref2: 494 quadros em ~58 s.
     Edit estilizado quase não passa de 0,5: o corte vem do `scanFile` e `spanAround` (≥ 0,12, até 8 quadros de cada
     lado) diz até onde a passagem vai; pico de 1 quadro = corte seco.
  2. `matchTransition` (src/analysis/trMatch.ts): quadro limpo antes (A) e depois (B) da passagem; cada transição de
     fx.ts desenhada entre A e B pelo próprio Engine (`frameOverride`, recipe de 2 cortes, `trDur` = duração medida)
     e comparada quadro a quadro (RGB 64 px). Nota = 1 − erro/erro do corte seco. Aceita ≥ 0,3 (`ACCEPT`).
  3. IA só 2ª opinião (`readTransitionsAI` com `which` = passagens graduais; Claude e, ligado no painel da IA, Gemini
     pelo servidor com secret GEMINI_API_KEY/GEMINI_MODEL): a sugestão entra se a medição der ≥ 0,2 (`CONFIRM`) e
     ficar perto da melhor. Nada bate: corte seco + `slot.trReview` (quadros da referência) em "Pra conferir".
  ref2: corte seco 0,27 s certo; escurecidos 4,50/5,91 s = flash_black 0,33/0,55; glitch de cor 9,94 s = 0,14
  (nenhuma da biblioteca) → Pra conferir.
- Edit3K (github.com/GX77/Edit3K): código MIT; o dataset (huggingface Gstar666/Edit3K) NÃO tem licença declarada
  e é feito com material de terceiros: não usar pra treinar sem confirmar com os autores.
- Flash preto/branco lido no brilho (reference.ts) só fica se a comparação com a biblioteca (`matchTransition`)
  confirmar; senão vai pra "Pra conferir" (escuro borrado e glitch viravam "flash preto" em 11 de 19 passagens).
- Edit de closes (`refTypicalFace` > 0,3): cena sem rosto (mão, chão) custa 1,8 em qualquer corte. Teste ref2 +
  honey2: 5 cortes sem rosto → 0.
- Transições novas (fx.ts/engine): `glitch_color` (glitch colorido: quadro em 2 faixas horizontais, cada uma com cor de
  canal viva, magenta/ciano/amarelo; usa o snap do corte anterior) e `rgb_blur` (canais se afastam com borrão e
  escurece até o corte). O glitch colorido é MEDIDO (`measureGlitch` em trMatch.ts): em cada quadro da referência, a
  linha que divide as faixas e o ganho por canal de cada faixa contra o quadro limpo (A antes; B ou A depois); só
  conta cor forte (um canal ≥ 1,8x outro). Fica em `slot.trSeq` (k = quadro em relação ao corte) e o engine repete
  (`measuredGlitch`); sem `trSeq` sorteia. ref2 9,94 s: glitch_color 0,45 (antes 0,14 → Pra conferir).
- (2026-12-19, substitui "Slowed padrão") Velocidade = a MEDIDA em cada corte da referência (quadros repetidos →
  0,5x liso; senão normal/'auto'); só o pedido na descrição muda todos. ref2 (ação em velocidade normal) saía toda 0,5x.
- Cor por corte (`withGlobalLook`): cor da referência naquele corte contra a da cena (70%) + mediana do edit (30%);
  brilho 0,85–1,6, saturação 0,2–1,5, temperatura ±0,3; corte da referência P&B (saturação < 0,04) sai P&B. Antes:
  só a mediana com limites curtos, edit frio e lavado saía quente.
- Comparação real ref2 × Edyx (honey2): tempo dos cortes igual; P&B, glitch colorido e flashes copiados. Continua
  diferente: a referência tem ação e câmera andando (corrida, água, whip borrado dentro do corte) e as cenas do honey2
  são conversa parada; o movimento de câmera medido (`camOn`) fica desligado.
- Movimento na escolha do trecho: a medida antiga não servia (referência saturava em 1,0 com quadros a 1,2 s; cenas
  com 1 quadro guardado ficavam −1). Agora `refFeat.rate` = diferença de cinza 64x36 em 0,15 s no meio do corte, a
  mesma medida do `motionTrack` dos trechos das cenas (`videoIndex`). `moveCost`: trecho que mexe menos que o corte
  é RELATIVO (corte/mediana da referência contra trecho/mediana das cenas) e só desempata (até 0,3): com peso
  alto vinham plano aberto, chão e outra pessoa. O movimento do edit vem da câmera medida. O "!" olha só plano e pessoa.
- Movimento de câmera da referência lido sempre na análise (`EDYX_NOCAM` desliga) e ligado (`camOn`) só nos cortes
  em que a câmera anda de verdade: pan ≥ 5%, zoom ≥ 6% ou giro ≥ 2°.
- Cena mais curta que o corte custa no máximo 1,2 (1,5 se a referência é slowed): o engine desacelera ela. Era 4 sem
  slowed na referência; com a velocidade medida (normal) os closes curtos do personagem saíam e entravam chão, costas
  e outra pessoa.
- Elenco sem a busca da mesma cena (padrão): `recipe.otherShow = true` antes do `distribute` (StartScreen). Sem isso
  um rosto da referência "batia" com um dos vídeos (engano entre atores, grupo misturado com o de bigode) e só ele podia
  entrar. ref2 + honey2: antes 5 cortes sem rosto e o de bigode; depois 20/20 com rosto, 16 do sem bigode (#11, o que
  mais aparece) e 4 da moça onde a referência mostra a Katniss.
- Transição `blur_dark` ("Escurecer desfocando": a imagem escurece e borra até o corte, a próxima entra escura e
  borrada e foca). É a passagem mais comum do ref2 (ganhou de flash preto em 7 passagens na comparação ±3 quadros).
- Movimento de câmera medido volta a ficar DESLIGADO por padrão (ligado em 19 cortes parecia efeito aleatório); fica
  guardado (`cam`) pra ligar no painel do corte.
- Descrição com "só o/a …", "apenas ele/ela", "um personagem só" (`readBrief().solo`): sem IA, `recipe.cast` = a
  pessoa principal dos vídeos antes do `distribute`. ref2 + honey2 "só o homem sem bigode": 20/20 cortes com ele.
- Fase 2 da auditoria (docs/AUDITORIA.md):
  - Projeto salvo em 2 partes: o edit (`projects`, pequeno) a cada mudança; cenas e elenco (`<id>/__scenes` no store
    'files', 6,6 MB com os quadros) só quando mudam (`data.split`). Projeto antigo migra no 1º salvamento. Antes os
    6,6 MB eram copiados a cada mudança do edit.
  - Relógio do player = música (<audio> currentTime alisado entre as atualizações, nunca volta por arredondamento);
    vídeo só muda de velocidade se atrasar > 1 quadro (degraus de 5%). Antes: 20 trocas de velocidade em 4 s; agora 2
    em 6 s, imagem a 5 ms da música (p90 12 ms).
  - Prévia lisa num Worker (src/render/smoothWorker.ts): o miolo do export está em src/render/renderCore.ts (sem
    nada da página; `RenderDeps` entrega arquivos e som). A página manda os vídeos (cópia leve), o som já montado
    (`renderTrack`, canais crus: Worker não tem OfflineAudioContext) e o CSS do Google Fonts (o Worker carrega as
    fontes das letras com FontFace). Canvas por `mkCanvas` (OffscreenCanvas no Worker) e `hooks` (playUrl/holder)
    em src/render/canvas.ts. `setRefRatio` é chamado no render (no Worker o formato "igual à referência" saía 9:16).
    Worker falhou ou sem OffscreenCanvas/WebCodecs → página, como antes (`EDYX_SMOOTH_MAIN` força). Tela durante a
    prévia: 708 ms de script e travadas de até 240 ms → 23 ms em 5,6 s.
  - Medidor (src/perf.ts, `EDYX_PERF` no localStorage ou ?perf): qps, travadas em 10 s, mudança→tela, memória,
    duração da prévia e do export; `window.__edyxPerf`.
  - O painel de navegador do app (onde o Claude testa) limita a 3–6 qps qualquer página que muda a tela: medir qps
    de verdade no Chrome normal/celular.
- Fase 3 (celular primeiro), medido com auditoria automática em 375x812 com toque (o que sai da tela, alvos < 40 px,
  letra < 11 px) em projetos, novo projeto, editor e gavetas:
  - Barra de ferramentas com até 6 botões que dividem a largura (antes 13 = 936 px rolando; corte 14): edit = Editar,
    Áudio, Texto, Efeitos, Transições, Mais; corte = Dividir, Velocidade, Efeito, Apagar, Mais (`FIRST` em
    MobileEditor). O resto vai pra gaveta "Mais" (`more`, grade de 4 botões grandes). IA só no botão do topo.
  - Toque: tudo fora da timeline com 44 px no `pointer: coarse` (botões pequenos, abas, seg, chips 36–40); botões do
    topo continuam com 34 px na tela e área de toque invisível (::before) de 44+.
  - Projetos: um aviso curto só (conta/navegador que apaga), os projetos aparecem sem rolar.
  - Novo projeto no celular: sem o parágrafo longo, botão "Escolher vídeo" grande (não há arrastar no toque),
    "Recriar edit" preso embaixo quando dá pra criar.
  - Celular deitado (`orientation: landscape` e altura ≤ 520): player à esquerda, timeline e ferramentas à direita;
    gaveta abre à direita na altura toda.
- Camada de IA no servidor (plano em docs/PLANO_IA.md; decisão da pessoa: só a REFERÊNCIA sobe, export fica no aparelho):
  migration 0003 (`jobs` com estado/etapa/progresso/erro e `providers` por IA, `analyses` com o mapa, bucket privado
  `refs` de 50 MB com pasta por conta). Função `edyx-jobs` (health/create/status/cancel/result; tarefa roda com
  `EdgeRuntime.waitUntil`; parada há 7 min vira "falhou"; até 2 por vez; 5 créditos com IA) e `edyx-webhook`
  (Replicate, assinatura conferida, `--no-verify-jwt`). Serviços em supabase/functions/_shared: env (secret que falta
  → `MissingKey`, nunca simula), gemini (File API: envio retomável → ACTIVE → pergunta com `video_metadata.fps` ≤ 24
  e schema → apaga), replicate, huggingface, recognition (cenas/transições/efeitos: medido no aparelho vale mais;
  IA só com id da biblioteca e confiança ≥ 0,5, senão nota), videoAnalysis (etapas), editMap (`validateMap`: id fora
  da biblioteca vira 'unknown'/'none' com nota). App: src/services/aiJobs.ts (envio, criar, acompanhar, cancelar);
  a biblioteca vai na tarefa (`DESC` de transAI + `EFFECTS`). Janela da IA mostra o estado real de cada IA do servidor.
- Análise sem travar a tela (medido com ref2 + honey2 2560 de 6 min): antes 15 min de análise com a tela travada
  534 s (77% no corte das cenas, até 0,44 s por vez). Corte das cenas num Worker (src/analysis/scanWorker.ts; medida
  em scanCore.ts: `measurePixels`, `grayOf`, `sceneKeeper`, a mesma na tela e no Worker): 91/91 cenas iguais,
  travada 190 s → 5 s nessa etapa; ref2: cenas, quadros e miniaturas idênticos. Sem Worker/OffscreenCanvas/
  VideoDecoder ou se falhar → `scanByDecode` na tela (`EDYX_SCAN_MAIN` força). Movimento de câmera não é mais lido
  na análise (~2,5 min pra uma opção que vem desligada): o painel do corte (`CamSwitch` em Inspector) lê aquele corte
  quando a pessoa liga; `EDYX_CAM` no localStorage lê na análise.
- Mais análise fora da tela (ref2 + honey2 2560 de 6 min, "só o homem sem bigode"): tela travada 272 s → ~4 s, análise
  713 → 677 s, mesmo edit (20 cortes, 91 cenas, mesmas transições).
  - TransNetV2 num Worker (src/analysis/transnetWorker.ts; `transnetFramesHere` é a leitura, na tela ou no Worker):
    ref2 494 quadros com números idênticos, tela travada 72 s → 0. `EDYX_TN_MAIN` força a tela.
  - IA de imagem num Worker que fica vivo (src/analysis/clipWorker.ts; `inferHere`): a tela só monta os pixels;
    vetores idênticos. `EDYX_CLIP_MAIN` força a tela.
  - Rosto num Worker (src/analysis/faceWorker.ts; `facesRaw`): a tela manda um ImageBitmap e recorta o rosto pra
    mostrar com a caixa que volta. No Worker a face-api precisa de `env.setEnv` com OffscreenCanvas (sem isso dá
    "environment is not defined" e caía pra tela sem avisar). Na tela a face-api NÃO repetia o resultado (mesmo
    quadro, descritor até 0,125 diferente entre duas leituras); no Worker repete exato. `EDYX_FACE_MAIN` força a tela.
  - Endereço do site num Worker: `setBaseHref`/`siteBase` (clip.ts) no lugar de `document.baseURI`.
  - `worker: { format: 'es' }` no vite.config.ts (Workers que carregam bibliotecas sob demanda não montam em iife).
  - Continuam na tela: comparação com a biblioteca de transições (`matchTransition`, desenha pelo Engine) e as
    leituras da referência (zoom/tremor, medidas por corte).
  - O painel de navegador do app desacelera a página sem foco (letras levaram 3 min parado e 1 min depois de um
    clique): medir tempo de análise com o painel em foco.
- Pessoa do edit escolhida pela pessoa (sem IA): descrição com "só o/a …" e 2+ pessoas em 3+ cenas → a análise para
  antes de montar e a tela de espera pergunta "Quem você quer no edit?" (rosto + uma cena dela + em quantas cenas;
  `feed.askCast`/`answerCast`; "Deixar o Edyx escolher" = a que mais aparece). Antes era sempre quem mais aparece:
  ref2 + honey2 saiu o de bigode (32 cenas) no lugar do sem bigode (31). Cancelar responde null.
- Catálogo de transições estilo After Effects (da skill replicar-edit, reescrito pro canvas; 86 no total): diagonais do
  whip, rolo de filme, esticar, giro anti-horário, giro com zoom, pêndulo, quique, carta virando, TV desligando, zoom
  borrado, negativo, pisca-pisca, cores separadas, vazamento de luz, VHS, pixelado (no engine, saída/entrada) e as de
  DUAS imagens em src/render/trx.ts (`OVERLAP`, usam o snap do corte anterior): máscaras (cortina, abre do meio,
  círculo, relógio, persiana, losango, coração, estrela, blocos, filme queimando, tinta, some o claro/escuro; rampa
  128 px guardada em cache, limiar m = (e(1+s)−R)/s), deslizar por cima, abrir ao meio, porta fechando, fatias, cubo,
  dissolver somando, dissolver com zoom, glitch misturando. Grupos novos no painel: Câmera, Máscara, Fusão, Luz e cor,
  Digital. Descrição de cada uma pra IA em `DESC` (transAI). Distorções (redemoinho, lente, ondas) ficaram de fora
  (caras no canvas 2D; dá pra fazer depois em WebGL).
- `matchTransition` em 2 passadas (como o identify.py): com > 12 candidatas, todas em 96 px e ~6 quadros, e só as 10
  melhores (+ glitch colorido) na comparação completa. Teste de resposta conhecida (cada transição desenhada entre 2
  quadros da ref2 e procurada entre todas): 62/62 novas e 20/20 antigas certas.
- Módulo Python à parte (analise_transicoes/, não mexe no app): `python analisar.py video.mp4` → analise.json com
  cortes (PySceneDetect + ajuste pro quadro de maior mudança), 10 quadros em volta, optical flow (Lucas-Kanade em
  pirâmide + RANSAC; Farneback se faltar ponto) → escala/giro/deslocamento por lado, brilho (pico contra as pontas) e
  glitch (bordas vermelho×azul batendo melhor deslocadas, ruído fino). Tipos só de: zoom_in, zoom_out, whip_pan,
  flash, glitch, corte_seco, desconhecido; modelo de visão só desempata e só com ANTHROPIC_API_KEY no ambiente.
  teste_analise.py: 6 clipes do FFmpeg, 6/6. Python 3.12 em AppData/Local/Programs/Python (scenedetect --no-deps:
  o pip queria trocar o OpenCV instalado). ref2: 2 escurecidos e 1 whip; glitch colorido (9,94 s) e escurecer
  desfocando saem como corte_seco (fora do que essas medidas veem).

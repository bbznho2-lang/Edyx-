# Auditoria do Edyx — Fase 1 (2026-12-19)

Medido no editor aberto com um projeto real (ref2 + honey2, 20 cortes, vídeo HEVC 2560 com cópia leve 540p),
Chrome no Windows (Intel Iris Xe, 12 núcleos, 16 GB). Nada foi mudado no código nesta fase.

## 1. Arquitetura atual

| Parte | Onde | Observação |
|---|---|---|
| Front | Vite + React 18 + TS + Zustand (`src/store.ts`) | 15 mil linhas; um store só com o edit todo (`recipe`) |
| Motor de edição | `src/store.ts` (`commit`, desfazer), `src/keyframes.ts`, `src/layers.ts` | Cada mudança troca o `recipe` inteiro |
| Renderizador | `src/render/engine.ts` (1248 linhas, Canvas 2D + WebGL2 no slowed) | 4 `<video>` fixos (decks) |
| Prévia lisa | `src/render/smoothPreview.ts` → `exportFast` | Renderiza o edit todo de novo a cada mudança |
| Export | `src/render/exportFast.ts` (Mediabunny + WebCodecs) e `exportVideo` (MediaRecorder) | 720p a 4K, no aparelho |
| Analisador | `src/analysis/*` (align 1079, text 1178, analyze 756, match 692 linhas) | Quase tudo na thread principal |
| IA | `src/ai.ts`, edge function `supabase/functions/edyx-ai` | Claude/Gemini só com imagens pequenas; vídeo não sobe |
| Jobs | Não existe sistema de jobs; a análise é uma função longa em `StartScreen.tsx` (546 linhas) | Sem cancelar e sem retomar |
| Projetos | `src/projects.ts` (IndexedDB + OPFS) | Salva sozinho 1,2 s depois de cada mudança |
| Workers | Só Whisper (`whisperWorker.ts`), Tesseract e ffmpeg.wasm têm worker próprio | O resto roda na tela |

## 2. O que foi medido

| Teste | Resultado | Leitura |
|---|---|---|
| Desenhar um quadro (`engine.draw`, 540x540) | 4 ms | Bom; não é o gargalo |
| Mudança no edit até aparecer na tela | 33 ms (2 quadros) | Bom no computador |
| 10 mudanças seguidas (como arrastar um controle) | 708 ms de script em 4 s, 22 travadas de 50–240 ms | **Ruim** |
| → de onde vem | 375 ms timers (prévia lisa + salvar), 135 ms `VideoEncoder` (prévia lisa), 93 ms IndexedDB (salvar), 85 ms React | Prévia lisa e autosave na thread da tela |
| Salvar o projeto (`saveCurrent`) | 118 ms, com travada de 61 ms | Grava 6,6 MB de cenas a cada mudança |
| Tamanho do estado | edit 268 KB, cenas **6,6 MB** (quadros e miniaturas em base64) | Pesa no salvar, no desfazer e na memória |
| Memória JS | 36–54 MB, volta ao normal depois | Sem vazamento visível em 1 h de uso |
| Tocar com a prévia lisa pronta | 60 qps, mas começa ~0,9 s atrasado | Aceitável |
| Relógio do player ao vivo | `performance.now()` + música no `<audio>` separada; 20 mudanças de velocidade do vídeo em 4 s | **Dessincroniza**: o relógio não segue a música |

**Atenção sobre o teste:** o painel de navegador onde testei limita a 3–6 qps qualquer página que muda a tela (uma
página vazia rolando também deu 5 qps). Por isso os números de qps tocando ao vivo daqui não valem; medi tempo de
processamento, que não depende do painel. O teste de qps de verdade tem que ser no Chrome normal e no celular.

## 3. Causas dos travamentos (por ordem de peso)

1. **Prévia lisa na thread da tela** (`smoothPreview.ts` → `exportFast.ts`): a cada mudança o edit inteiro é
   decodificado, desenhado e codificado de novo (VideoEncoder + desenho no canvas da página). Ela cede a vez entre
   quadros, mas cada quadro já passa de 50 ms; no celular, de 3 a 5x mais. É a maior fonte de travadas depois de mexer.
2. **Autosave grava tudo** (`projects.ts` `saveCurrent`): 6,6 MB de cenas (quadros base64 em `scene.frames`,
   `aiFrame`, `thumb`) clonados pro IndexedDB a cada mudança, mesmo quando só o edit mudou.
3. **Estado imutável grande**: cada `commit` cria um `recipe` novo; Timeline (`Timeline.tsx`) e Preview assinam o
   `recipe` inteiro e redesenham todos os clipes, faixas e a onda a cada mudança (sem virtualização).
4. **Relógio sem mestre** (`engine.ts` `play/now/syncVideos`): o tempo vem de `performance.now()`, a música toca à
   parte e os vídeos são corrigidos mudando `playbackRate` sem parar. Resultado: som e imagem escorregam e o vídeo
   "engasga" a cada correção. O certo é o relógio do áudio (`AudioContext.currentTime`) mandar em tudo.
5. **Análise na thread da tela**: `scanFile`, rostos (tfjs), CLIP e TransNetV2 (onnxruntime com `proxy = false`),
   alinhamento, overlays e 33 leituras de `getImageData` rodam na página. A análise dura 12–15 min e a tela fica
   pesada nesse tempo; não dá pra cancelar.
6. **Arquivos grandes**: HEVC 2560 precisa de conversão (ffmpeg.wasm, ~11 min pra 3,5 min de vídeo) e da cópia leve
   (2,6 min); as duas competem com a análise.
7. **Código acumulado**: `Editor.tsx` só chama `MobileEditor`; `Inspector.tsx` e partes de `Panels.tsx` (831 linhas)
   se repetem; `alignSlots`/`overlayDetect` ficam desligados por padrão (busca da mesma cena) mas continuam no pacote.

## 4. Conflito de regra pra decidir

O pedido diz "processamento pesado no servidor". A regra do projeto (CLAUDE.md) é **vídeo nunca sobe pro
servidor**. As duas não cabem juntas. Opções:
- manter tudo no aparelho e tirar o peso da tela com Workers (sem custo de servidor, privacidade total);
- servidor de GPU pra análise e export (mais rápido no celular, mas custa caro por vídeo e muda a promessa de
  privacidade; Supabase não roda isso, precisaria de outro serviço).

## 5. Plano de correção (uma fase por vez, cada uma testada antes da próxima)

**Fase 2 — travamentos e sincronia (sem mudar a interface)** — feita em 2026-12-19 (ver CLAUDE.md); falta medir no celular
- Prévia lisa num Worker com OffscreenCanvas (o `Engine` já desenha com `frameOverride`); sem suporte, só depois de
  parado 3 s e com resolução menor. Cancelar a prévia antiga quando o edit muda.
- Autosave separado: edit (pequeno) a cada mudança; cenas só quando mudam; quadros das cenas em blobs à parte.
- Relógio mestre = áudio (`AudioContext`); vídeos seguem o relógio com seek só quando passa de 1 quadro de erro.
- Medidor de desempenho embutido (`EDYX_PERF`): qps do player, travadas, tempo de commit, memória, tempo de export.

**Fase 3/4 — interface mobile-first, player e timeline**
- Timeline com seletores finos (cada clipe assina o próprio corte), só os clipes visíveis na tela, régua em canvas.
- Zoom pela pinça ancorado no dedo; snap em cortes, batidas e agulha; arrastar com posição em tempo (não em px).

**Fase 5 — biblioteca de efeitos**: efeitos em shader WebGL (GL Transitions é MIT; frei0r é GPL e só serve em
servidor/ffmpeg), parâmetros com keyframes e curvas, presets salvos.

**Fase 6/7 — reconhecimento**: hoje já há TransNetV2 + comparação com a biblioteca; mover pra Worker, avaliar
TransVLM/LeanScene (licença e pesos), e só então efeitos novos (Diamond Blur, Double Flash etc.) com nota de
confiança visível.

**Fase 8/9 — reprodução automática e export**: análise como job com progresso/cancelar/retomar; export em Worker.

## 6. Testes que faltam (não dá pra fazer aqui)
- qps real no Chrome normal, no iPhone (Safari) e num Android de pouca memória;
- vídeo 4K e 9:16 longos;
- abrir/reabrir projeto depois de fechar o navegador no celular.

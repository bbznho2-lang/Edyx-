# Edyx — copie qualquer edit

## O que é
Web app (PWA no futuro) em português do Brasil, com público global. O usuário envia um vídeo de referência,
o app detecta cortes e batidas, monta uma "receita" (slots com tempo, efeito, transição, overlay, texto)
e encaixa os clipes do usuário. Depois ele lapida tudo numa timeline estilo CapCut e exporta em 9:16.

## Regras de arquitetura (não quebrar)
- Vídeos e clipes do usuário NUNCA sobem pro servidor. Análise, preview e export rodam no navegador.
- Render próprio em `<canvas>` (src/render/engine.ts). Sem Remotion e sem render em servidor.
- Overlays são desenhados por código (src/render/overlays.ts): sem arquivo e sem licença. Overlays em arquivo
  (WebM com alfa) podem entrar depois, hospedados no Bunny ou R2.
- Câmera lenta automática: `sourceTime()` reduz a velocidade quando o trecho do clipe é mais curto que o slot.
- Export atual: MediaRecorder em tempo real (MP4 no Chrome/Edge, WebM como alternativa).
  Próximo passo: WebCodecs + Mediabunny pra exportar mais rápido que tempo real.
- Servidor (próximas fases) = só Supabase (Auth, Postgres com RLS, Edge Functions) + Stripe (assinatura mensal,
  trimestral e anual). Chave da Claude API só em secret do Supabase.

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
- src/analysis/analyze.ts: detectCuts, detectBeats, buildRecipe, recipeFromBpm, autoAssign, readClip
- src/render/engine.ts: Engine (preview), sourceTime, exportVideo
- src/render/overlays.ts: biblioteca de overlays com busca e categorias
- src/components/: StartScreen, Editor, Preview, Panels (Mídia, Overlays, Efeitos, Texto, Áudio), Inspector, Timeline, ExportModal

## Próximas fases
1. Claude API (Haiku) pra identificar os efeitos da referência a partir de ~40 frames (edge function + cache por SHA-256)
2. Login e assinatura (Supabase + Stripe), export 1080p e IA só no pago
3. Export rápido com WebCodecs + Mediabunny
4. PWA (vite-plugin-pwa) e depois TWA na Play Store
5. Salvar projetos no IndexedDB

## Como trabalhar
- Uma fase por vez; rodar `npm run build` antes de terminar e testar no Chrome.
- Textos da interface em português do Brasil.
- Antes de instalar uma lib nova, explicar por quê.

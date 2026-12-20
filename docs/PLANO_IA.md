# Edyx — plano técnico das IAs e do motor (2026-12-19)

Fase 3 (camada de APIs) escrita em 2026-12-19; falta publicar no Supabase (precisa da sua autorização). A auditoria de travamentos está em `docs/AUDITORIA.md`.

## 1. O que existe hoje (conferido no repositório)

| Parte | O que é | Situação |
|---|---|---|
| Frontend | Vite + React 18 + TypeScript + Zustand, CSS puro | funciona |
| Hospedagem | Vercel e Cloudflare Pages (`dist`), site estático | no ar |
| Login | Supabase Auth (email+senha), `src/account.ts` | funciona |
| Banco | Supabase Postgres com RLS: `profiles`, `projects`, `ai_cache` (migrations 0001 e 0002) | funciona |
| Servidor | 1 Edge Function `edyx-ai` (Deno): exige login, plano pago, créditos, cache SHA-256; chama Claude (`claude-sonnet-5-5`) ou Gemini (`gemini-2.5-flash`) com **quadros JPEG**, nunca vídeo | publicada (URL no `.env.production`) |
| Chaves | `ANTHROPIC_API_KEY` e `GEMINI_API_KEY` só em secret do Supabase; `.env.production` só tem valores públicos | Gemini depende de você pôr o secret |
| Arquivos | vídeos ficam **no aparelho** (OPFS/IndexedDB, `src/projects.ts`); a conta guarda só o edit | funciona |
| Motor | render próprio em canvas (`src/render/engine.ts`); export quadro a quadro com WebCodecs + Mediabunny (`renderCore.ts`); prévia lisa num Worker | funciona |
| Timeline/player | `MobileEditor.tsx`, `Timeline.tsx`, `Preview.tsx`; 4 decks de vídeo; cópia leve 540p | funciona; Fase 4 pendente (zoom/snap/virtualização) |
| Análise local (sem servidor) | cortes quadro a quadro (`scanFile`), TransNetV2 (ONNX no navegador), comparação com a biblioteca (`trMatch.ts`), rostos (face-api), elenco, MobileCLIP, OCR (tesseract), Whisper, fps, câmera, borrão, overlays | funciona |

Fases 1 (auditoria) e 2 (travamentos) do pedido novo já foram feitas (commits aca68ec e 62d62cc).

## 2. Modelos citados: o que dá pra usar de verdade

| Modelo/serviço | Código | Pesos | Como rodaria no Edyx | Decisão |
|---|---|---|---|---|
| **TransNetV2** | sim (MIT) | sim | já roda no navegador (`transnet.ts`) | manter |
| **TransVLM** (HeyGen, 2026) | sim (`heygen-com/TransVLM`) | sim (`HeyGenAI/TransVLM-Qwen3-VL-4B-Instruct`, base Qwen3-VL 4B) | precisa de GPU: Replicate (modelo próprio via Cog) ou Hugging Face Inference Endpoint | **melhor candidato** pro tipo de transição; licença dos pesos a confirmar no cartão do modelo (o artigo é CC BY-NC-SA) |
| **Oscars / VEU-Bench** | benchmark público | pesos do Oscars não encontrados | — | fora até publicarem |
| **LeanScene** | não encontrado | não encontrado | — | fora (não achei o projeto) |
| **PySceneDetect / OpenCV** | sim (BSD/Apache) | não usa | só em servidor Python; o navegador já faz o mesmo (`scanFile`) | só se houver render no servidor |
| **MediaPipe** | sim (Apache 2) | sim | roda no navegador (Face Landmarker, 478 pontos) | troca opcional do face-api pra boca/rosto mais preciso |
| **Gemini API** | API | — | vídeo inteiro pela File API (até 2 GB grátis/20 GB pago), `videoMetadata.fps` até 24 qps, offsets de início/fim | **1º modelo a conectar** (mapa da edição) |
| **Hugging Face** | API (Inference Providers / Endpoints) | — | hospedar TransVLM ou CLIP maior | alternativa ao Replicate pro TransVLM |
| **Replicate** | API + webhooks | — | roda TransVLM (Cog) de forma assíncrona; webhook avisa o Supabase | recomendado pra fila de GPU |
| **GL Transitions** | sim (MIT, GLSL) | — | roda em WebGL2 no navegador (prévia e export) | **entrar na biblioteca** |
| **frei0r / MLT / FFmpeg** | sim (GPL/LGPL, C) | — | só em servidor (container) | só se houver render no servidor |

Fontes: [TransVLM](https://chence17.github.io/TransVLM/), [artigo TransVLM](https://arxiv.org/html/2604.27975v1), [VEU-Bench](https://labazh.github.io/VEU-Bench.github.io), [Gemini vídeo](https://ai.google.dev/gemini-api/docs/video-understanding), [VideoMetadata](https://googleapis.github.io/js-genai/release_docs/interfaces/types.VideoMetadata.html).

## 3. O conflito que você precisa decidir

O pedido diz "IA e export pesado na nuvem". A regra do projeto (CLAUDE.md) diz "vídeos nunca sobem pro servidor".

- **Gemini e TransVLM precisam do vídeo da referência** (Gemini lê o arquivo; TransVLM lê sequências de quadros). Quadros soltos não servem pra ver transição de 2–8 quadros.
- **Render no servidor precisa dos vídeos da série** (centenas de MB por episódio) e de uma máquina com FFmpeg. Edge Function do Supabase não serve (limite de tempo e sem FFmpeg); seria um serviço novo (Replicate, Modal, Fly ou Cloud Run), pago por uso.

Proposta:
1. **Só a referência sobe** (edit curto do TikTok, ≤ 60 s, ≤ 50 MB), pro Supabase Storage num bucket privado, apagada depois da análise. Os vídeos da série continuam no aparelho.
2. **Export continua no aparelho** (WebCodecs funciona no Chrome Android e Safari iOS 17+). Render no servidor só depois, como opção paga, se o export do celular não der conta nos testes reais.

## 4. Arquitetura proposta

```
App (navegador)                       Supabase                                  Fora
─────────────────                     ────────                                  ────
envia referência ──upload assinado──▶ Storage: refs/<user>/<job>.mp4
cria tarefa ───────────────────────▶ tabela jobs (estado, etapa, erro, RLS)
                                      Edge Function edyx-jobs:
                                        ├─ GeminiService ────────────────────▶ Gemini File API
                                        ├─ ReplicateService (TransVLM) ──────▶ Replicate ─┐
                                        └─ webhook edyx-webhook ◀──────────────────────────┘
                                      tabela analyses (JSON do mapa)
app lê o estado (Realtime/consulta) ◀─ jobs
aplica o mapa no edit (local) ───────▶ motor do navegador (preview e export)
```

Módulos no servidor (`supabase/functions/_shared/`): `GeminiService`, `HuggingFaceService`, `ReplicateService`, `VideoAnalysisService` (orquestra), `TransitionRecognitionService`, `SceneDetectionService`, `EffectRecognitionService`. Interface única: `start(job) → id`, `status(id)`, `result(id)`, `cancel(id)`.

Sem chave: a função responde `{"missing": "GEMINI_API_KEY"}` e o app mostra "Gemini não configurado" (nada é simulado).

### Mapa da edição (JSON validado)
Cada item: `timestamp_start`, `timestamp_end`, `scene_id`, `transition_type` (só ids da biblioteca ou `unknown`), `effect_type`, `effect_parameters`, `intensity`, `duration`, `keyframes`, `easing`, `audio_sync` (batida mais perto), `confidence`, `source` (local/gemini/transvlm). Junta o que o navegador mede (cortes exatos) com o que as IAs dizem; transição só entra se a comparação com a biblioteca (`trMatch.ts`) confirmar, senão vai pra "Pra conferir".

### Banco (migration 0003)
`jobs` (id, user, kind, status: queued/running/done/failed/canceled, step, progress, error, created/updated), `analyses` (job, map jsonb, models usados), bucket `refs` privado com política por usuário e limpeza automática.

## 5. Chaves que você vai precisar pôr no Supabase (secrets)

| Integração | Secret | Onde pegar | Quando |
|---|---|---|---|
| Gemini | `GEMINI_API_KEY` | aistudio.google.com → API keys | Fase 4 |
| Replicate | `REPLICATE_API_TOKEN` | replicate.com → Account → API tokens | Fase 6 |
| Hugging Face | `HF_TOKEN` (só se escolher HF em vez do Replicate) | huggingface.co → Settings → Access Tokens | Fase 6 |

Você mesmo cola em Supabase → Edge Functions → Secrets. Eu nunca digito chave. `.env.example` vai listar os nomes sem valor.

## 6. Ordem de trabalho

| Fase | O que entrega | Teste |
|---|---|---|
| 3 Camada de APIs | migration `jobs`/`analyses`, bucket `refs`, função `edyx-jobs` com os serviços, erro claro de chave faltando, cancelar | chamada sem chave → erro certo; com chave → tarefa criada |
| 4 1º modelo (Gemini) | upload da referência, Gemini com fps 24, mapa da edição em JSON validado | ref2.mp4: mapa com os 20 cortes |
| 5 Teste completo | script de ponta a ponta (upload → IA → mapa → recipe → player → export) + falha de API, sem chave e cancelamento | rodado aqui, com relatório |
| 6 Reconhecimento | TransVLM no Replicate com webhook (se a licença permitir) | passagens do ref2 contra o que já foi conferido à mão |
| 7 Biblioteca | GL Transitions em WebGL2 + efeitos que faltam (Diamond Blur, Zoom/Radial Blur, Double Flash, Cross Zoom, Blur Dissolve…), cada um com parâmetros e keyframes | cada efeito desenhado e comparado |
| 8 Reprodução | mapa → recipe com as regras (sem repetir cena, sem inventar transição) | ref2 + honey2 lado a lado |
| 9 Celular e export | timeline virtualizada (antiga Fase 4), export em Worker, teste em Safari iOS e Chrome Android reais | medidas no aparelho |

# Edyx

Copie qualquer edit com as suas cenas. Editor de vídeo por referência que roda 100% no navegador.

## Rodar no seu computador

```bash
npm install
npm run dev
```

Abra o endereço que aparecer (normalmente http://localhost:5173) no Chrome ou no Edge.

## Continuar com o Claude Code

Na pasta do projeto, rode `claude`. O arquivo `CLAUDE.md` explica a arquitetura e as próximas fases.
Exemplo de primeiro pedido: "Leia o CLAUDE.md e implemente a fase 5: salvar projetos no IndexedDB".

## Publicar

`npm run build` gera a pasta `dist/`, pronta pro Cloudflare Pages (comando de build: `npm run build`, pasta: `dist`).

## IA no servidor (app publicado)

O Edyx funciona sem IA: cortes, ritmo, cenas iguais à referência (quadro a quadro), velocidade, movimento de câmera,
giro, flashes, desfoque, RGB split, overlays, cor e textos são medidos no próprio aparelho. A IA (Claude) entra
pra ler o pedido escrito e reconhecer o que não dá pra medir. No app publicado ela passa por uma função no Supabase,
com a chave guardada lá:

1. Criar um projeto no Supabase e rodar `supabase/migrations/0001_edyx.sql` (tabelas `profiles` e `ai_cache`, com RLS).
2. `supabase functions deploy edyx-ai` e `supabase secrets set ANTHROPIC_API_KEY=sk-ant-...`.
3. No build do app: `VITE_EDYX_AI_URL=https://<projeto>.supabase.co/functions/v1/edyx-ai`.
4. Falta fazer (fase 2): tela de login (Supabase Auth) que guarda o token da sessão, e o webhook do Stripe que
   muda `profiles.plan` e `profiles.credits`. Sem login, o app publicado continua sem IA (o modo local com a chave
   da própria pessoa é só pra teste).

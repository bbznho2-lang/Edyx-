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

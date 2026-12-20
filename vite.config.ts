import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build:single` gera um único index.html (útil pra demo/artifact).
export default defineConfig(({ mode }) => ({
  // caminhos relativos: o app abre de qualquer endereço (servidor local, link publicado, subpasta)
  base: './',
  // host: o celular na mesma rede Wi-Fi abre pelo endereço "Network" que aparece na janela do atalho
  server: { host: true },
  plugins: [react(), ...(mode === 'single' ? [viteSingleFile()] : [])],
  // Workers em módulo ES: os da análise (TransNetV2, IA de imagem, rosto) carregam bibliotecas sob demanda
  worker: { format: 'es' },
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist' },
}));

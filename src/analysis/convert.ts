/**
 * Vídeo que o navegador não abre (HEVC/H.265 sem suporte, codec estranho): o Edyx converte sozinho pra MP4 H.264
 * dentro do navegador (ffmpeg.wasm, nada sobe pro servidor) e segue a análise com a cópia. Só na primeira vez:
 * a cópia fica guardada no projeto.
 *
 * O arquivo é lido direto do disco (WORKERFS), sem copiar o vídeo inteiro pra memória. Sai em 720p (até 1280 de
 * largura), 30 qps no máximo, com o som. Os arquivos do ffmpeg ficam em public/ffmpeg (o .wasm em base64 de gzip,
 * como os outros modelos).
 */
let core: Promise<{ coreURL: string; wasmURL: string }> | null = null;

async function unpackWasm(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const bin = atob((await r.text()).trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')));
  return URL.createObjectURL(new Blob([await out.arrayBuffer()], { type: 'application/wasm' }));
}

function files() {
  core ??= (async () => {
    const base = new URL('ffmpeg/', document.baseURI).href;
    return { coreURL: base + 'ffmpeg-core.js', wasmURL: await unpackWasm(base + 'ffmpeg-core.wasm.gz.txt') };
  })();
  return core;
}

/** Converte `file` pra MP4 H.264 que o navegador abre. `onProgress` recebe 0–1. */
export async function convertForBrowser(file: File, width: number, height: number, onProgress: (p: number) => void): Promise<File> {
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const ff = new FFmpeg();
  const { coreURL, wasmURL } = await files();
  await ff.load({ coreURL, wasmURL });
  ff.on('progress', ({ progress }) => onProgress(Math.max(0, Math.min(1, progress))));
  try {
    await ff.createDir('/in');
    await ff.mount('WORKERFS' as any, { files: [file] }, '/in');
    // 720p no lado menor (vídeo em pé continua em pé), largura par; 30 qps no máximo
    const portrait = height > width;
    const scale = portrait ? 'scale=720:-2' : 'scale=-2:720';
    const args = ['-i', `/in/${file.name}`, '-vf', `${scale},fps=fps='min(source_fps,30)'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '/out.mp4'];
    let code = await ff.exec(args);
    if (code !== 0) {
      // sem som (ou som estranho): tenta só a imagem
      code = await ff.exec(['-i', `/in/${file.name}`, '-vf', `${scale}`, '-r', '30', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '/out.mp4']);
    }
    if (code !== 0) throw new Error('a conversão não terminou');
    const data = await ff.readFile('/out.mp4');
    const name = file.name.replace(/\.[^.]+$/, '') + ' (convertido).mp4';
    return new File([data as BlobPart], name, { type: 'video/mp4' });
  } finally {
    try { await ff.unmount('/in'); } catch { /* já saiu */ }
    ff.terminate();
  }
}

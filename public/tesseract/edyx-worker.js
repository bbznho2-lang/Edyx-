// Worker do OCR: igual ao do tesseract.js, mas os idiomas vêm em base64 (.gz.txt),
// porque nem todo lugar onde o Edyx é publicado serve arquivos .gz.
const realFetch = self.fetch.bind(self);
self.fetch = async (url, opts) => {
  const u = String(url);
  if (u.endsWith('.traineddata.gz')) {
    const r = await realFetch(u + '.txt', opts);
    if (!r.ok) return r;
    const bin = atob((await r.text()).trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes);
  }
  return realFetch(url, opts);
};
importScripts('worker.min.js');

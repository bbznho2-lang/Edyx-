// Voltar (botão do celular, do navegador ou gesto): volta uma etapa dentro do app em vez de sair dele.
// Guarda uma entrada a mais no histórico; ao voltar, quem está aberto por último (gaveta, tela) trata e a entrada
// é recolocada. Nos projetos (início) ninguém trata e o voltar sai do app normalmente.
const handlers: (() => boolean)[] = [];

/** Registra quem trata o voltar (o último registrado vem primeiro). Devolve true se tratou. */
export function onBack(fn: () => boolean) {
  handlers.push(fn);
  return () => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); };
}

export function goBack() {
  for (let i = handlers.length - 1; i >= 0; i--) if (handlers[i]()) return true;
  return false;
}

let installed = false;
export function installBack() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  history.pushState({ edyx: 1 }, '');
  window.addEventListener('popstate', () => {
    if (goBack()) history.pushState({ edyx: 1 }, '');
  });
}

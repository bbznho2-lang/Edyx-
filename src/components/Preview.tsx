import { useEffect, useRef, useState } from 'react';
import { useMobile } from './MobileEditor';
import { totalDuration, useStore } from '../store';
import { Engine, layerBox, slotAt, textBox } from '../render/engine';
import { deleteLayer, endLayerEdit, setLayer } from '../layers';
import { deleteText } from './Panels';
import { engineRef, fmt, seekTo } from '../render/engineRef';
import { frameSize, ASPECTS, type Aspect } from '../types';
import { IconPause, IconPlay, IconRedo, IconUndo } from './Icons';
import { keyIndexAt, localOf, toggleKey } from '../keyframes';
import { makeProxies, onProxy } from '../proxy';
import { contentRect, holdSmooth, scheduleSmooth, smoothReady, SmoothPlayer, useSmoothState } from '../render/smoothPreview';
import { lyricPhrase } from '../lyrics';

export function Preview() {
  const mobile = useMobile();
  const canvas = useRef<HTMLCanvasElement>(null);
  const recipe = useStore((s) => s.recipe);
  const clips = useStore((s) => s.clips);
  const audio = useStore((s) => s.audio);
  const playing = useStore((s) => s.playing);
  const previewOverlay = useStore((s) => s.previewOverlay);
  const dur = totalDuration(recipe);
  const compare = useStore((s) => s.compare);
  const refUrl = useStore((s) => s.reference?.url);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const size = frameSize(recipe.aspect, 540);
  const smooth = useRef<SmoothPlayer | null>(null);
  const smoothState = useSmoothState();
  // prévia lisa refeita sempre que o edit muda (com o vídeo parado)
  useEffect(() => { scheduleSmooth(); }, [recipe, clips, audio]);

  useEffect(() => {
    const e = new Engine(canvas.current!, () => {
      const st = useStore.getState();
      return { recipe: st.recipe, clips: st.clips, audio: st.audio, referenceUrl: st.reference?.url, previewOverlay: st.previewOverlay };
    });
    e.onTime = (t) => useStore.getState().setTime(t);
    e.onEnd = () => useStore.getState().setPlaying(false);
    engineRef.current = e;
    smooth.current = new SmoothPlayer(canvas.current!);
    e.drawStill(useStore.getState().time);
    return () => { e.destroy(); smooth.current?.destroy(); engineRef.current = null; };
  }, []);

  // cópia leve pra editar (proxy): faz em segundo plano e, pronta, o player passa a usar ela
  useEffect(() => { makeProxies(clips); }, [clips]);
  useEffect(() => onProxy(() => { if (!useStore.getState().playing) engineRef.current?.drawStill(useStore.getState().time); scheduleSmooth(); }), []);
  // menor andamento entre as cópias sendo feitas (-1 = nenhuma): número, pra não redesenhar à toa
  const proxyP = useStore((s) => { const v = Object.values(s.proxy); return v.length ? Math.min(...v) : -1; });
  // a prévia lisa espera a cópia leve (sai dela, bem mais rápido); as duas juntas disputavam o processador
  const makingProxy = proxyP >= 0;
  useEffect(() => { if (!makingProxy) return; holdSmooth(true); return () => holdSmooth(false); }, [makingProxy]);

  // redesenha quando algo muda com o vídeo parado
  useEffect(() => { if (!playing) engineRef.current?.drawStill(useStore.getState().time); }, [recipe, clips, audio, playing, previewOverlay, size.w, size.h]);

  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    const st = useStore.getState();
    if (playing) {
      // prévia pronta: toca o vídeo renderizado (liso, igual ao export); senão, o player ao vivo
      const from = st.time >= dur - 0.05 ? 0 : st.time;
      const go = smoothReady() && smooth.current?.play(from, (t) => useStore.getState().setTime(t), () => useStore.getState().setPlaying(false));
      if (!go) e.play(st.time);
    } else {
      smooth.current?.stop();
      e.stop();
      e.drawStill(st.time);
    }
  }, [playing]);

  /** Arrastar no preview move a cena dentro do quadro (enquadramento). */
  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const st = useStore.getState();
    // texto selecionado: tocar fora dele só tira a seleção (não mexe no enquadramento sem querer)
    if (st.selectedTextId) { st.selectText(undefined); return; }
    if (st.selectedLayerId) { st.selectLayer(undefined); return; }
    const slot = st.recipe.slots[slotAt(st.recipe, st.time)];
    // como no CapCut: tocar no vídeo toca/pausa; arrastar a imagem só enquadra o corte que está ESCOLHIDO
    // (antes qualquer toque escolhia o corte e um arrastinho sem querer mexia no enquadramento)
    if (!slot?.clipId || st.selectedSlotId !== slot.id) {
      const x0 = e.clientX, y0 = e.clientY;
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointerup', up);
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 10) { const s2 = useStore.getState(); s2.select(undefined); s2.setPlaying(!s2.playing); }
      };
      window.addEventListener('pointerup', up);
      return;
    }
    if (st.playing) st.setPlaying(false);
    const before = st.recipe;
    const f0 = slot.frame ?? { x: 0, y: 0, zoom: 1 };
    const rect = e.currentTarget.getBoundingClientRect();
    const x0 = e.clientX, y0 = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    const move = (ev: PointerEvent) => {
      const fx = clamp(f0.x - ((ev.clientX - x0) / rect.width) * 2.2);
      const fy = clamp(f0.y - ((ev.clientY - y0) / rect.height) * 2.2);
      useStore.setState({ recipe: { ...before, slots: before.slots.map((s) => (s.id === slot.id ? { ...s, frame: { ...f0, x: fx, y: fy } } : s)) } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const s = useStore.getState();
      if (s.recipe !== before) useStore.setState({ past: [...s.past, before], future: [] });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const ar = size.w / size.h;
  const cmp = compare !== 'off' && refUrl ? compare : 'off';
  return (
    <section className="stage" aria-label="Preview">
      <div className="stage-head"><span>Player</span><span className="hint">escolha um corte e arraste a imagem pra enquadrar</span></div>
      <div className={`cmp ${cmp}`} style={{ ['--ar' as string]: ar }}>
        {cmp === 'side' && (
          <figure key="ref" className="cmp-box"><figcaption>Referência</figcaption><RefVideo url={refUrl!} /></figure>
        )}
        {cmp === 'off' && <LayerBoxes canvas={canvas} />}
        {cmp === 'off' && <TextLayer canvas={canvas} />}
        <figure key="out" className="cmp-box out">
          {cmp === 'side' && <figcaption>Edyx</figcaption>}
          <div className="cmp-frame">
            <canvas ref={canvas} width={size.w} height={size.h} style={{ aspectRatio: `${size.w} / ${size.h}` }}
              className={size.w > size.h ? 'wide' : ''} onPointerDown={onPointerDown} />
            {cmp === 'wipe' && <Wipe url={refUrl!} />}
            {cmp === 'ref' && <div className="cmp-over full"><RefVideo url={refUrl!} /><span className="cmp-tag l">Referência</span></div>}
          </div>
        </figure>
      </div>
      {/* chips de andamento e modos de comparação ficam POR CIMA do vídeo (a barra fica limpa como no CapCut) */}
      {refUrl && cmp === 'off' && (
        <button className="cmp-fab" onClick={() => useStore.setState({ compare: 'side' })} aria-label="Comparar com a referência" title="Comparar com a referência">⇆ Referência</button>
      )}
      <div className="stage-chips">
        {proxyP >= 0 && <span className="smooth-chip" title="Fazendo uma cópia leve do vídeo pra pular entre os cortes sem travar (o export usa o original)">cópia leve {Math.round(proxyP * 100)}%</span>}
        {typeof smoothState === 'number' && <span className="smooth-chip" title="Renderizando o edit quadro a quadro pra tocar liso">prévia lisa {Math.round(smoothState * 100)}%</span>}
        {smoothState === 'ok' && <span className="smooth-chip ok" title="O player toca o edit renderizado, igual ao vídeo exportado">liso</span>}
      </div>
      {cmp !== 'off' && (
        <div className="cmp-modes" role="group" aria-label="Jeito de comparar">
          {([['side', 'Lado a lado'], ['wipe', 'Cortina'], ['ref', 'Só referência']] as const).map(([id, name]) => (
            <button key={id} className="chip" aria-pressed={cmp === id} onClick={() => useStore.setState({ compare: id })}>{name}</button>
          ))}
          <button className="chip" onClick={() => useStore.setState({ compare: 'off' })} aria-label="Parar de comparar">✕</button>
        </div>
      )}
      <div className="player-bar">
        <TimeLabel dur={dur} />
        <button className="play" onClick={() => useStore.getState().setPlaying(!playing)} aria-label={playing ? 'Pausar' : 'Reproduzir'}>
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        <div className="pb-right">
          <KeyButton />
          {!mobile && <button className="icon-btn" onClick={() => seekTo(0)} aria-label="Voltar ao início" title="Voltar ao início">⏮</button>}
          <button className="icon-btn" onClick={() => useStore.getState().undo()} disabled={!canUndo} aria-label="Desfazer" title="Desfazer (Ctrl+Z)"><IconUndo size={20} /></button>
          <button className="icon-btn" onClick={() => useStore.getState().redo()} disabled={!canRedo} aria-label="Refazer" title="Refazer (Ctrl+Shift+Z)"><IconRedo size={20} /></button>
        </div>
      </div>
    </section>
  );
}

/** Tempo do player: só ele redesenha a cada quadro (o player inteiro redesenhando travava o play). */
function TimeLabel({ dur }: { dur: number }) {
  const time = useStore((s) => Math.floor(s.time * 10) / 10);
  return <span className="time"><b>{fmt(time)}</b> / {fmt(dur)}</span>;
}

/** Vídeo da referência preso ao relógio do edit (mesmo tempo, tocando ou parado). */
function RefVideo({ url }: { url: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (playing) {
      if (Math.abs(v.currentTime - time) > 0.08) v.currentTime = time;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - time) > 0.02) v.currentTime = time;
    }
  }, [time, playing]);
  return <video ref={video} src={url} muted playsInline preload="auto" aria-label="Edit de referência" />;
}

/** Cortina: a referência por cima do resultado, cortada na linha que a pessoa arrasta. */
function Wipe({ url }: { url: string }) {
  const [split, setSplit] = useState(50);
  function drag(e: React.PointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setSplit(Math.max(0, Math.min(100, ((ev.clientX - box.left) / box.width) * 100)));
    move(e.nativeEvent);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  return (
    <>
      <div className="cmp-over" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}><RefVideo url={url} /></div>
      <div className="cmp-line" style={{ left: `${split}%` }} onPointerDown={drag} role="slider" aria-label="Divisão entre referência e Edyx"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)} tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') setSplit((v) => Math.max(0, v - 5)); if (e.key === 'ArrowRight') setSplit((v) => Math.min(100, v + 5)); }} />
      <span className="cmp-tag l">Referência</span><span className="cmp-tag r">Edyx</span>
    </>
  );
}

/**
 * Camada de edição de texto por cima do player (com o vídeo parado): cada texto na tela vira uma caixa.
 * Tocar escolhe; arrastar move (gruda no meio, com linha guia); a bolinha do canto muda o tamanho;
 * tocar duas vezes (ou no lápis) escreve direto no vídeo; a lixeira apaga.
 */
function TextLayer({ canvas }: { canvas: React.RefObject<HTMLCanvasElement> }) {
  const texts = useStore((s) => s.recipe.texts ?? []);
  // tocando, as caixas nem aparecem: não redesenha a cada quadro
  const time = useStore((s) => (s.playing ? -1 : s.time));
  const playing = useStore((s) => s.playing);
  const sel = useStore((s) => s.selectedTextId);
  const [rect, setRect] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // botão "Escrever" da barra do texto: abre a escrita direto no vídeo
  useEffect(() => {
    const go = () => { const id = useStore.getState().selectedTextId; if (id) setEditing(id); };
    window.addEventListener('edyx:edit-text', go);
    return () => window.removeEventListener('edyx:edit-text', go);
  }, []);
  const [guide, setGuide] = useState({ x: false, y: false });
  const lastTap = useRef({ id: '', at: 0 });

  useEffect(() => {
    const c = canvas.current;
    const host = c?.closest('.stage') as HTMLElement | null;
    if (!c || !host) return;
    const upd = () => {
      const a = contentRect(c), b = host.getBoundingClientRect();
      setRect({ l: a.left - b.left, t: a.top - b.top, w: a.width, h: a.height });
    };
    upd();
    const ro = new ResizeObserver(upd);
    ro.observe(c); ro.observe(host);
    window.addEventListener('resize', upd);
    return () => { ro.disconnect(); window.removeEventListener('resize', upd); };
  }, [canvas]);
  useEffect(() => { if (playing) setEditing(null); }, [playing]);

  if (!rect || !canvas.current || playing) return null;
  const W = canvas.current.width, H = canvas.current.height;
  const shown = texts.filter((t) => time >= t.start && time < t.end);

  /** Arrasta (mover ou mudar tamanho) com desfazer de uma vez só no fim. */
  function drag(e: React.PointerEvent, id: string, mode: 'move' | 'size') {
    e.stopPropagation();
    e.preventDefault();
    const st = useStore.getState();
    st.selectText(id);
    const before = useStore.getState().recipe;
    const item = before.texts?.find((t) => t.id === id);
    if (!item || !rect) return;
    const s0 = item.style, x0 = e.clientX, y0 = e.clientY;
    const box = textBox(item, W, H);
    const host = (e.currentTarget as HTMLElement).closest('.tx-layer')!.getBoundingClientRect();
    const cx = host.left + box.cx * host.width, cy = host.top + box.cy * host.height;
    const d0 = Math.max(8, Math.hypot(x0 - cx, y0 - cy));
    let moved = false;
    const cl = (v: number) => Math.max(0.03, Math.min(0.97, v));
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 4) moved = true;
      if (!moved) return;
      let style = s0;
      if (mode === 'move') {
        let x = cl(s0.x + (ev.clientX - x0) / rect.w), y = cl(s0.y + (ev.clientY - y0) / rect.h);
        const gx = Math.abs(x - 0.5) < 0.02 && s0.align === 'center', gy = Math.abs(y - 0.5) < 0.015;
        if (gx) x = 0.5;
        if (gy) y = 0.5;
        setGuide({ x: gx, y: gy });
        style = { ...s0, x, y };
      } else {
        const d = Math.hypot(ev.clientX - cx, ev.clientY - cy);
        style = { ...s0, size: Math.max(0.015, Math.min(0.2, s0.size * (d / d0))) };
      }
      useStore.setState({ recipe: { ...before, texts: (before.texts ?? []).map((t) => (t.id === id ? { ...t, style } : t)) } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuide({ x: false, y: false });
      const s = useStore.getState();
      if (s.recipe !== before) useStore.setState({ past: [...s.past, before], future: [] });
      if (!moved && mode === 'move') {
        const now = performance.now();
        if (lastTap.current.id === id && now - lastTap.current.at < 400) setEditing(id); // toque duplo: escrever
        lastTap.current = { id, at: now };
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <div className="tx-layer" style={{ left: rect.l, top: rect.t, width: rect.w, height: rect.h }}>
      {guide.x && <div className="tx-guide v" />}
      {guide.y && <div className="tx-guide h" />}
      {shown.map((t) => {
        const b0 = textBox(t, W, H);
        // caixa mínima (letra pequena): os botões do canto ficam fora da letra e dá pra pegar com o dedo
        const b = { ...b0, w: Math.max(b0.w, 120 / Math.max(1, rect.w)), h: Math.max(b0.h, 48 / Math.max(1, rect.h)) };
        const on = sel === t.id;
        const style: React.CSSProperties = {
          left: `${(b.cx - b.w / 2) * 100}%`, top: `${(b.cy - b.h / 2) * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`,
          transform: b.rot ? `rotate(${b.rot}deg)` : undefined,
        };
        return (
          <div key={t.id} className={`tx-box${on ? ' on' : ''}`} style={style} onPointerDown={(e) => drag(e, t.id, 'move')}
            role="button" tabIndex={0} aria-label={`Texto: ${t.content}. Arraste pra mover, toque duas vezes pra escrever.`}
            onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter') setEditing(t.id); if (e.key === 'Delete') deleteText(t.id); }}>
            {on && editing !== t.id && (
              <>
                <button className="tx-act del" aria-label="Apagar texto" onPointerDown={(e) => e.stopPropagation()} onClick={() => deleteText(t.id)}>✕</button>
                <button className="tx-act edit" aria-label="Escrever o texto" onPointerDown={(e) => e.stopPropagation()} onClick={() => setEditing(t.id)}>✎</button>
                <span className="tx-size" aria-label="Arraste pra mudar o tamanho" onPointerDown={(e) => drag(e, t.id, 'size')} />
              </>
            )}
            {editing === t.id && <InlineText id={t.id} sizePx={t.style.size * rect.h} onDone={() => setEditing(null)} />}
          </div>
        );
      })}
    </div>
  );
}

function InlineText({ id, sizePx, onDone }: { id: string; sizePx: number; onDone: () => void }) {
  const item = useStore((s) => s.recipe.texts?.find((t) => t.id === id));
  // etapa de letra de música: escreve a frase inteira (vale pra todas as etapas)
  const phrase = useStore((s) => lyricPhrase(s.recipe.texts ?? [], id));
  const [v, setV] = useState(phrase || item?.content || '');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  if (!item) return null;
  const save = () => { if (v.trim() && v !== (phrase || item.content)) useStore.getState().updateText(id, { content: v, review: undefined }); onDone(); };
  return (
    <textarea ref={ref} className="tx-inline" value={v} aria-label="Texto" onChange={(e) => setV(e.target.value)} onBlur={save}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') onDone(); }}
      style={{ fontSize: Math.max(16, sizePx), fontFamily: `"${item.style.font}", Sora, sans-serif`, fontWeight: item.style.weight, color: item.style.color, textAlign: item.style.align }} />
  );
}

/**
 * Sobreposições no vídeo parado: cada uma vira uma caixa. Tocar escolhe; arrastar move; a bolinha do canto muda o
 * tamanho; ✕ apaga. Um passo de desfazer por arraste.
 */
function LayerBoxes({ canvas }: { canvas: React.RefObject<HTMLCanvasElement> }) {
  const layers = useStore((s) => s.recipe.layers ?? []);
  const time = useStore((s) => (s.playing ? -1 : s.time));
  const playing = useStore((s) => s.playing);
  const sel = useStore((s) => s.selectedLayerId);
  const [rect, setRect] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const c = canvas.current;
    const host = c?.closest('.stage') as HTMLElement | null;
    if (!c || !host) return;
    const upd = () => { const a = contentRect(c), b = host.getBoundingClientRect(); setRect({ l: a.left - b.left, t: a.top - b.top, w: a.width, h: a.height }); };
    upd();
    const ro = new ResizeObserver(upd);
    ro.observe(c); ro.observe(host);
    return () => ro.disconnect();
  }, [canvas]);
  if (!rect || !canvas.current || playing) return null;
  const W = canvas.current.width, H = canvas.current.height;
  const shown = layers.filter((L) => time >= L.start && time < L.end);
  if (!shown.length) return null;

  function drag(e: React.PointerEvent, id: string, mode: 'move' | 'size') {
    e.stopPropagation(); e.preventDefault();
    useStore.getState().selectLayer(id);
    const L0 = useStore.getState().recipe.layers?.find((x) => x.id === id);
    if (!L0 || !rect) return;
    const x0 = e.clientX, y0 = e.clientY;
    const host = (e.currentTarget as HTMLElement).closest('.ly-layer')!.getBoundingClientRect();
    const b = layerBox(L0, time - L0.start, W, H);
    const cx = host.left + b.cx * host.width, cy = host.top + b.cy * host.height;
    const d0 = Math.max(8, Math.hypot(x0 - cx, y0 - cy));
    const move = (ev: PointerEvent) => {
      if (mode === 'move') setLayer(id, { x: L0.x + ((ev.clientX - x0) / rect.w) * 2, y: L0.y + ((ev.clientY - y0) / rect.h) * 2 });
      else setLayer(id, { scale: Math.max(0.05, Math.min(4, L0.scale * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0))) });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); endLayerEdit(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <div className="tx-layer ly-layer" style={{ left: rect.l, top: rect.t, width: rect.w, height: rect.h }}>
      {shown.map((L) => {
        const b = layerBox(L, time - L.start, W, H);
        const on = sel === L.id;
        return (
          <div key={L.id} className={`tx-box ly-box${on ? ' on' : ''}`} onPointerDown={(e) => drag(e, L.id, 'move')}
            role="button" tabIndex={0} aria-label={`Sobreposição ${L.name}. Arraste pra mover.`}
            style={{ left: `${(b.cx - b.w / 2) * 100}%`, top: `${(b.cy - b.h / 2) * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, transform: b.rot ? `rotate(${b.rot}deg)` : undefined }}>
            {on && (
              <>
                <button className="tx-act del" aria-label="Apagar sobreposição" onPointerDown={(e) => e.stopPropagation()} onClick={() => deleteLayer(L.id)}>✕</button>
                <span className="tx-size" aria-label="Arraste pra mudar o tamanho" onPointerDown={(e) => drag(e, L.id, 'size')} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Botão ◇ do CapCut: com um corte escolhido, põe (◆) ou tira o losango na agulha. */
function KeyButton() {
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  const time = useStore((s) => (s.playing ? -1 : s.time));
  if (!slot || time < 0) return null;
  const inside = time >= slot.start - 0.001 && time <= slot.end + 0.001;
  const here = inside && keyIndexAt(slot, localOf(slot, time)) >= 0;
  return (
    <button className={`icon-btn key-btn${here ? ' on' : ''}`} disabled={!inside} onClick={() => toggleKey(slot.id)}
      aria-label={here ? 'Tirar o losango (keyframe) da agulha' : 'Pôr um losango (keyframe) na agulha'} aria-pressed={here}
      title="Keyframe: marca como a imagem está aqui (zoom, posição, giro, opacidade)">
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 9-9 9-9-9z" fill={here ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /><path d={here ? 'M8 12h8' : 'M12 8v8M8 12h8'} stroke={here ? 'var(--bg)' : 'currentColor'} strokeWidth="2" strokeLinecap="round" /></svg>
    </button>
  );
}

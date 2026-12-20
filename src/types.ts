export type EffectId =
  | 'none' | 'zoom_in' | 'zoom_out' | 'zoom_slow' | 'zoom_punch' | 'radial_blur'
  | 'shake' | 'shake_soft' | 'shake_beat' | 'sway' | 'speed_ramp'
  | 'glitch' | 'rgb_split' | 'blur_in' | 'beat_pulse' | 'mirror' | 'spin_in'
  | 'strobe' | 'contrast_pop' | 'glow' | 'echo' | 'stutter';

export type TransitionId =
  | 'cut' | 'flash_white' | 'flash_black' | 'double_flash' | 'exposure'
  | 'whip_left' | 'whip_right' | 'whip_up' | 'whip_down'
  | 'push_left' | 'push_right' | 'push_up' | 'push_down'
  | 'zoom_thru' | 'zoom_back' | 'spin' | 'shake' | 'blur' | 'glitch' | 'glitch_color' | 'rgb_blur' | 'blur_dark' | 'dissolve'
  // catálogo estilo After Effects (src/render/trx.ts e engine)
  | 'whip_upleft' | 'whip_upright' | 'whip_downleft' | 'whip_downright' | 'roll_left' | 'roll_right' | 'roll_up' | 'roll_down' | 'spin_ccw' | 'spinzoom_cw' | 'spinzoom_ccw' | 'swing_cw' | 'swing_ccw' | 'bounce' | 'stretch_left' | 'stretch_right' | 'stretch_up' | 'stretch_down' | 'flip_x' | 'flip_y' | 'tv' | 'radial' | 'invert' | 'strobe' | 'chroma' | 'leak' | 'vhs' | 'pixelate' | 'glitchmix' | 'wipe_left' | 'wipe_right' | 'wipe_up' | 'wipe_down' | 'wipe_diag' | 'barn_h' | 'barn_v' | 'iris_open' | 'iris_close' | 'clock' | 'blinds' | 'diamond' | 'heart' | 'star' | 'blocks' | 'burn' | 'ink' | 'lumafade_bright' | 'lumafade_dark' | 'add' | 'crosszoom' | 'slide_left' | 'slide_right' | 'slide_up' | 'slide_down' | 'split_h' | 'split_v' | 'door_h' | 'door_v' | 'slices_h' | 'slices_v' | 'cube_left' | 'cube_right';

/** Um quadro do glitch colorido: faixa de cima até y (0–1) e a de baixo; ganho por canal [r,g,b] de cada faixa
 * (null = imagem limpa), se a faixa usa a imagem do corte anterior (snap) e o deslocamento (fração da largura). */
export type GlitchBand = { g: [number, number, number] | null; snap?: boolean; dx?: number };
export type GlitchFrame = { k: number; y: number; top: GlitchBand; bot: GlitchBand };

export type ColorGrade = 'none' | 'teal_orange' | 'bw' | 'vintage' | 'high_contrast';

export type TextAnim = 'none' | 'pop' | 'fade' | 'type' | 'rise';

export type Aspect = 'ref' | '9:16' | '4:5' | '1:1' | '16:9';

export type SlotOverlay = { id: string; opacity: number };

/** Overlay como bloco na faixa da timeline (estilo CapCut): começa, termina e pode cobrir vários cortes. */
export type OverlayItem = { id: string; overlayId: string; start: number; end: number; opacity: number };

/** Enquadramento da cena dentro do quadro: x/y de -1 a 1 (posição), zoom a partir de 1. */
export type Frame = { x: number; y: number; zoom: number; rot?: number; /** imagem espelhada (medido na referência) */ flip?: boolean };

/**
 * Keyframe medido num quadro do corte (tempo local do corte). cx/cy/hf/rot: recorte do original que a referência
 * mostra (centro em fração, altura em fração, giro em graus); gain/off: exposição (ref = gain·orig + off·255);
 * blur: desfoque (fração da altura); mb/ma: motion blur (comprimento em fração da altura, ângulo em graus);
 * rgb: RGB split (fração da largura).
 */
/** Caminho de câmera copiado da referência (tempo local do corte): imagem deslocada x/y (fração do quadro), escala z (já com o zoom que esconde a borda), giro r (rad). */
export type CamKey = { t: number; x: number; y: number; z: number; r: number };

export type Key = { t: number; /** instante do original mostrado nesse quadro (velocidade medida quadro a quadro) */ s?: number; cx: number; cy: number; hf: number; rot: number; gain: number; off: number; blur?: number; mb?: number; ma?: number; rgb?: number };

/** Efeito empilhado num corte: começa e termina em segundos dentro do corte, com força própria. */
export type FxItem = { id: string; effect: EffectId; start: number; end: number; intensity: number };

/** keyframe da pessoa (losango na timeline, como no CapCut): segundos dentro do corte e como a imagem está ali */
export type UserKey = { t: number; zoom: number; x: number; y: number; rot: number; opacity: number };

export type Slot = {
  id: string;
  start: number;            // segundos na timeline final
  end: number;
  clipId?: string;          // vídeo de origem (episódio ou clipe)
  sceneId?: string;         // cena detectada que está nesse corte
  win?: number;             // qual trecho da cena (cena longa dá vários cortes, um trecho depois do outro)
  clipOffset: number;       // segundo do vídeo de origem onde começa
  clipEnd?: number;         // fim da cena no vídeo de origem (não invade a próxima cena)
  effect: EffectId;
  intensity: number;        // 0 a 2
  speed: 'auto' | number;   // auto = câmera lenta se a cena for curta
  transitionOut: TransitionId;
  /** este corte repete a imagem de um corte anterior da referência (id dele): recebe a mesma cena, no mesmo ponto */
  repeatOf?: string;
  /** força da transição de saída (1 = normal; flash mais forte e mais longo acima de 1) */
  trStrength?: number;
  /** duração medida da transição na referência (segundos antes e depois do corte), ex.: flash de 1 quadro */
  trDur?: { out: number; in: number };
  /** y = centro do texto (0 topo, 1 base); size = altura da letra em fração da altura do quadro */
  text?: { content: string; anim: TextAnim; y?: number; size?: number; color?: string; fromReference?: boolean };
  frame?: Frame;
  /** keyframes da pessoa: zoom, posição, giro e opacidade ao longo do corte (interpolados) */
  kf?: UserKey[];
  /** movimento de câmera da referência (corte não achado nos vídeos): a cena anda, aproxima e gira igual */
  cam?: CamKey[];
  /** true = movimento de câmera ligado (desligado por padrão: ficava um balanço que a referência não tem) */
  camOn?: boolean;
  /** borrão de movimento medido na referência (comprimento, ângulo em graus); vale sem keyframes medidos e com `blurOn !== false` */
  refBlur?: { len: number; ang: number };
  blurOn?: boolean;
  /** onde está o rosto na cena (fração da imagem): o movimento de câmera aproxima em volta dele */
  anchor?: { x: number; y: number };
  curve?: import('./render/speed').CurveId; // curva de velocidade (slowed suave, montagem…)
  smooth?: boolean;                          // câmera lenta suave: mistura quadros pra não travar
  /** medidas do corte da referência (pra escolher a cena parecida) */
  refFeat?: ShotFeatures;
  /** a pessoa escolheu a cena desse corte (não troca ao recombinar) */
  manual?: boolean;
  /** a cena escolhida não parece com o corte da referência (motivo) */
  mismatch?: string;
  /** transição da referência que nenhuma da biblioteca explicou (comparação quadro a quadro): fica corte seco e
   *  vai pra "Pra conferir" com os quadros da referência; `guess` = a mais perto (ou a que a IA disse) */
  /** glitch colorido medido na referência, quadro a quadro (k = quadro em relação ao corte; k < 0 antes) */
  trSeq?: GlitchFrame[];
  trReview?: { frames: string[]; guess?: string; score: number };
  /** cor do corte ajustada pra ficar igual ao plano da referência */
  look?: Look;
  /** corte de cor pura (flash de poucos quadros medido na referência): pinta essa cor em vez de cena */
  flat?: string;
  /** lugares dos vídeos já recusados nesse corte ("Corrigir com IA" não volta neles) */
  avoid?: { clipId: string; at: number }[];
  /** mais efeitos no mesmo corte, cada um no seu trecho (segundos do corte) e com sua força */
  fx?: FxItem[];
  /** keyframes medidos quadro a quadro na referência (movimento, exposição, desfoque, RGB split) */
  keys?: Key[];
  /** usar os keyframes medidos (a pessoa pode desligar e voltar ao enquadramento simples) */
  keysOn?: boolean;
  /** como o corte saiu da leitura da referência (antes de qualquer ajuste): "igual à referência" volta pra isso */
  orig?: { effect: EffectId; intensity: number; transitionOut: TransitionId; fx?: FxItem[]; speed: 'auto' | number; curve?: import('./render/speed').CurveId; smooth?: boolean; keysOn?: boolean; look?: Look };
  /** o corte foi achado quadro a quadro nos vídeos: confiança, instante, velocidade, zoom, espelho e curva medidos */
  aligned?: { score: number; at: number; speed: number; zoom: number; flip: boolean; curve?: import('./render/speed').CurveId; sure?: boolean; mid?: number; midX?: number; /** overlays medidos (o que a referência tem por cima do quadro original) */ overlays?: { id: string; strength: number }[] };
};

/** Estilo de um texto (como o do CapCut): fonte, tamanho, cor, contorno, sombra, posição, giro, opacidade. */
export type TextStyle = {
  font: string;
  weight: number;
  size: number;       // altura da letra em fração da altura do quadro
  color: string;
  stroke?: { color: string; width: number }; // largura em fração do tamanho da letra
  shadow?: { color: string; blur: number };
  bg?: string;        // caixa atrás do texto (legenda)
  x: number;          // centro, 0 a 1
  y: number;
  align: 'left' | 'center' | 'right';
  rotation: number;   // graus
  opacity: number;
  upper?: boolean;
  /** largura da letra (1 = normal; 0,82 = estreita como Arial Narrow), medida na referência */
  stretch?: number;
};

/** Texto como bloco na faixa de texto da timeline: começa, termina e tem estilo próprio. */
export type TextItem = {
  id: string;
  start: number;
  end: number;
  content: string;
  anim: TextAnim;
  style: TextStyle;
  fromReference?: boolean;
  /** como o texto foi lido na referência (pra "refazer igual à referência") */
  orig?: { content: string; anim: TextAnim; start: number; end: number; style: TextStyle };
  /** por que conferir (leitura incerta), quando vem da referência */
  review?: string;
};

export const DEFAULT_TEXT_STYLE: TextStyle = { font: 'Sora', weight: 800, size: 0.045, color: '#ffffff', stroke: { color: '#000000', width: 0.12 }, x: 0.5, y: 0.72, align: 'center', rotation: 0, opacity: 1 };

export const FONTS: { id: string; name: string }[] = [
  { id: 'Sora', name: 'Sora' },
  { id: 'Montserrat', name: 'Montserrat' },
  { id: 'Arimo', name: 'Arial' },
  { id: 'Anton', name: 'Anton' },
  { id: 'Bebas Neue', name: 'Bebas Neue' },
  { id: 'Oswald', name: 'Oswald' },
  { id: 'Playfair Display', name: 'Playfair' },
  { id: 'Permanent Marker', name: 'Marker' },
  { id: 'Pacifico', name: 'Pacifico' },
  { id: 'Courier Prime', name: 'Máquina' },
];

export type Recipe = {
  bpm?: number;
  texts?: TextItem[];
  /** quadros por segundo da referência (a base de tempo do edit e do export) */
  fps?: number;
  /** largura/altura da referência (os keyframes medidos guardam o recorte nessa proporção) */
  refAr?: number;
  /** aplicar a cor de cada plano da referência nos cortes (padrão: sim) */
  matchColor?: boolean;
  /** personagens achados na referência e nos vídeos (rosto), pra cada corte usar cena com as mesmas pessoas */
  people?: CastMember[];
  /** quem pode aparecer no edit (ids); vazio/ausente = o elenco da referência */
  cast?: number[];
  /** leituras da referência que ficaram de fora (pareciam não ser texto do edit): a pessoa adiciona se quiser */
  textDrafts?: TextItem[];
  /** volume da trilha, 0 a 2 (1 = original) */
  volume?: number;
  /** sobreposições (vídeo/foto por cima), na ordem de baixo pra cima */
  layers?: Layer[];
  /** som estilo CapCut (src/render/sound.ts): fades, velocidade (slowed), reverb, onde a música começa */
  sound?: SoundFx;
  beats: number[];
  colorGrade: ColorGrade;
  /** a referência é de outra série (os planos não estão nos vídeos): elenco é trocado (casal → casal), nunca "mesma pessoa" */
  otherShow?: boolean;
  /** trechos de cena recusados (`cena@trecho`: sem o personagem principal), nunca escolhidos de novo */
  badWins?: string[];
  aspect: Aspect;
  slots: Slot[];
  overlays: OverlayItem[];
};

/** mistura da sobreposição com o vídeo de baixo (como no CapCut) */
export type LayerBlend = 'normal' | 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken' | 'soft-light';
/** sobreposição: vídeo ou foto da pessoa por cima do edit (picture-in-picture), com lugar, tamanho e losangos */
export type Layer = {
  id: string;
  kind: 'video' | 'image';
  /** blob: URL do arquivo (gravado no projeto como 'layer:<id>') */
  url: string;
  name: string;
  w: number;
  h: number;
  /** duração do vídeo (s) */
  dur?: number;
  /** tempo no edit */
  start: number;
  end: number;
  /** de onde o vídeo começa (s) */
  offset: number;
  /** centro (-1 a 1, 0 = meio) e tamanho (1 = cabe inteiro no quadro) */
  x: number;
  y: number;
  scale: number;
  rot: number;
  opacity: number;
  blend?: LayerBlend;
  kf?: UserKey[];
};

export type SoundFx = {
  /** segundos de fade no começo / no fim do edit */
  fadeIn?: number;
  fadeOut?: number;
  /** velocidade da música, 0,5 a 2 (sem manter o tom: mais lento = mais grave) */
  speed?: number;
  /** reverb, 0 a 1 */
  reverb?: number;
  /** segundo da música em que o edit começa */
  start?: number;
};

export type Clip = {
  id: string;
  name: string;
  url: string;      // object URL (o arquivo nunca sai do aparelho)
  duration: number;
  width: number;
  height: number;
  thumb: string;    // dataURL
  /** área com imagem (sem as faixas pretas do próprio vídeo), em fração da largura/altura */
  box?: { x: number; y: number; w: number; h: number };
};

/** Medidas de um plano pra comparar cortes da referência com cenas: rosto (tipo de plano), movimento e cor. */
export type ShotFeatures = {
  face: number; faceOk: boolean; motion: number; bright: number; sat: number; warm: number;
  /** movimento no miolo do corte: diferença média de cinza 64x36 em 0,15 s (mesma medida do `motionTrack` das cenas) */
  rate?: number;
  /** "jeito" da imagem (MobileCLIP, 512 números de comprimento 1), quando a IA de imagem carregou */
  emb?: number[] | null;
  /** onde está o rosto (0 a 1), -1 sem rosto */
  fx?: number; fy?: number;
  /** abertura da boca do rosto principal (0 = fechada; > 0,06 = falando/aberta) */
  mouth?: number;
  /** contraste (desvio do brilho) */
  con?: number;
  /** quem aparece (ids de `recipe.people`) */
  people?: number[];
};

/** Correção de cor de um corte pra ficar com a cor do plano da referência (filtros do canvas). */
/** Uma pessoa reconhecida pelo rosto: recorte, quantas vezes aparece na referência e nas cenas, e o rosto médio. */
export type CastMember = { id: number; crop: string; inRef: number; inScenes: number; d: number[] };

export type Look = { bright: number; contrast: number; saturate: number; warm: number   /** medido comparando com o mesmo quadro do vídeo original (vale sem ligar a opção de cor) */
  exact?: boolean;
  /** cor do edit todo (mediana da referência contra a das cenas): vale sem ligar a opção de cor */
  global?: boolean;
};

/** Um trecho contínuo de um vídeo de origem, entre dois cortes. */
export type Scene = {
  id: string;
  clipId: string;
  start: number;
  end: number;
  thumb: string;
  aiFrame?: string;  // quadro pra IA reconhecer personagens
  frames?: string[]; // quadros 640x360 da cena (rostos)
  features?: ShotFeatures;
  enabled: boolean;
};

export type AudioSource = { kind: 'none' } | { kind: 'reference' } | { kind: 'file'; url: string; name: string };

export type Reference = { name: string; url: string; duration: number };

/** Proporção (largura/altura) do edit de referência: o formato "Igual à referência" usa essa. */
let refRatio = 9 / 16;
export function setRefRatio(r?: number) { if (r && isFinite(r) && r > 0.2 && r < 5) refRatio = r; }

export const ASPECTS: { id: Aspect; name: string; ratio: number }[] = [
  { id: 'ref', name: 'Igual à referência', get ratio() { return refRatio; } },
  { id: '9:16', name: 'TikTok / Reels', ratio: 9 / 16 },
  { id: '4:5', name: 'Feed', ratio: 4 / 5 },
  { id: '1:1', name: 'Quadrado', ratio: 1 },
  { id: '16:9', name: 'YouTube', ratio: 16 / 9 },
];

export const aspectRatio = (aspect: Aspect) => (ASPECTS.find((a) => a.id === aspect) ?? ASPECTS[1]).ratio;

/** Tamanho do quadro: `short` é o lado menor (540 no preview, 720 a 2160 no export). */
export function frameSize(aspect: Aspect, short: number) {
  const r = aspectRatio(aspect);
  const even = (n: number) => Math.round(n / 2) * 2;
  return r <= 1 ? { w: even(short), h: even(short / r) } : { w: even(short * r), h: even(short) };
}

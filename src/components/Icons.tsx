type P = { size?: number };
const S = ({ size = 20, children }: P & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const IconMedia = (p: P) => <S {...p}><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10 9.5v5l4-2.5z" /></S>;
export const IconOverlay = (p: P) => <S {...p}><rect x="3" y="7" width="12" height="12" rx="2.5" /><path d="M9 5h10a2 2 0 0 1 2 2v10" /></S>;
export const IconFx = (p: P) => <S {...p}><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z" /><path d="M18 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" /></S>;
export const IconText = (p: P) => <S {...p}><path d="M5 6V5h14v1M12 5v14M9 19h6" /></S>;
export const IconAudio = (p: P) => <S {...p}><path d="M9 18V6l11-2v12" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></S>;
export const IconPlay = (p: P) => <S {...p}><path d="M7 5v14l12-7z" fill="currentColor" /></S>;
export const IconPause = (p: P) => <S {...p}><path d="M8 5v14M16 5v14" strokeWidth="3" /></S>;
export const IconSun = (p: P) => <S {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></S>;
export const IconMoon = (p: P) => <S {...p}><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" /></S>;
export const IconUndo = (p: P) => <S {...p}><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></S>;
export const IconRedo = (p: P) => <S {...p}><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></S>;
export const IconExport = (p: P) => <S {...p}><path d="M12 15V3M7 8l5-5 5 5" /><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" /></S>;
export const IconUpload = (p: P) => <S {...p}><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 20h16" /></S>;
export const IconSearch = (p: P) => <S {...p}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></S>;
export const IconClose = (p: P) => <S {...p}><path d="M6 6l12 12M18 6L6 18" /></S>;
export const IconSplit = (p: P) => <S {...p}><path d="M12 3v18" /><path d="M8 7l-4 5 4 5M16 7l4 5-4 5" /></S>;
export const IconTrash = (p: P) => <S {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></S>;
export const IconMagic = (p: P) => <S {...p}><path d="M4 20L16 8M14 4v3M18 8h3M17.5 4.5l-2 2" /></S>;
export const IconSlow = (p: P) => <S {...p}><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9 2h6" /></S>;
export const IconCheck = (p: P) => <S {...p}><path d="M5 12.5l4.5 4.5L19 7" /></S>;
export const IconFrame = (p: P) => <S {...p}><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><circle cx="12" cy="12" r="2.5" /></S>;
export const IconTransition = (p: P) => <S {...p}><rect x="3" y="6" width="8" height="12" rx="2" /><rect x="13" y="6" width="8" height="12" rx="2" /><path d="M10 12h4" /></S>;
export const IconFilter = (p: P) => <S {...p}><circle cx="9" cy="10" r="5" /><circle cx="15" cy="10" r="5" /><circle cx="12" cy="15" r="5" /></S>;
export const IconCopy = (p: P) => <S {...p}><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></S>;

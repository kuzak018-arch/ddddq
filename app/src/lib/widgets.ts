/** The small widget windows over the game (Rust: overlay.rs WIDGETS). No-ops in a plain browser. */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import { listen } from '@tauri-apps/api/event';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';

export type WidgetKind = 'timers' | 'now' | 'gold' | 'creeps' | 'networth' | 'alerts' | 'media';
export const WIDGET_KINDS: WidgetKind[] = ['timers', 'now', 'gold', 'creeps', 'networth', 'alerts', 'media'];
export const WIDGET_NAMES: Record<WidgetKind, string> = {
  timers: 'Таймеры (над миникартой): руны, лотосы, ночь, тир нейтралок, Рошан и Терзатель',
  now: 'Сейчас (над таймерами): какой скилл качать, ночь для героев, шанс драфта',
  gold: 'Золото (справа снизу): следующий предмет, тайминг, выкуп',
  creeps: 'Крипы: добивания к этой минуте против обычного на твоём герое',
  networth: 'Нетворс: насколько ты впереди или позади топов на твоём герое к этой минуте',
  alerts: 'Напоминания (над панелью скиллов): всплывают за 15–20 с до рун, лотосов, терзателя и стаков',
  media: 'Плеер (SoundCloud / музыка): отдельный виджет с обложкой и переключением треков без сворачивания Доты',
};
/** Short names for the overlay's «Виджеты» menu. */
export const WIDGET_SHORT: Record<WidgetKind, string> = {
  timers: 'Таймеры',
  now: 'Сейчас',
  gold: 'Золото',
  creeps: 'Крипы',
  networth: 'Нетворс',
  alerts: 'Над скиллами',
  media: 'Плеер',
};
/** On unless turned off: the widgets added later are on for those who never touched them. */
export const widgetOn = (on: Partial<Record<WidgetKind, boolean>> | undefined, k: WidgetKind) => on?.[k] ?? true;

export const DEFAULT_WIDGET_SCALE: Partial<Record<WidgetKind, number>> = {
  timers: 0.85,
};

export function clampWidgetScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.max(0.6, Math.min(1.3, v)) * 100) / 100;
}

export function widgetScaleOf(
  ov: { widgetScale?: number; widgetScales?: Partial<Record<WidgetKind, number>> } | undefined,
  kind: WidgetKind,
): number {
  const per = ov?.widgetScales?.[kind];
  if (typeof per === 'number' && Number.isFinite(per)) return clampWidgetScale(per);
  if (typeof ov?.widgetScale === 'number' && Number.isFinite(ov.widgetScale)) return clampWidgetScale(ov.widgetScale);
  return DEFAULT_WIDGET_SCALE[kind] ?? 1;
}

export interface WidgetPreset {
  id: 'minimal' | 'full' | 'stream';
  label: string;
  hint: string;
  widgets: Record<WidgetKind, boolean>;
  widgetScale: number;
  mediaCompact: boolean;
}

export const WIDGET_PRESETS: WidgetPreset[] = [
  {
    id: 'minimal',
    label: 'Минимал',
    hint: 'Только таймеры Доты, напоминания над скиллами и плеер',
    widgets: { timers: true, alerts: true, media: true, now: false, gold: false, creeps: false, networth: false },
    widgetScale: 0.82,
    mediaCompact: false,
  },
  {
    id: 'full',
    label: 'Полный HUD',
    hint: 'Все 7 виджетов: таймеры, скилл, золото, крипы, нетворс, стаки, плеер',
    widgets: { timers: true, now: true, gold: true, creeps: true, networth: true, alerts: true, media: true },
    widgetScale: 0.88,
    mediaCompact: false,
  },
  {
    id: 'stream',
    label: 'Под стрим',
    hint: 'Аккуратный HUD для записи/стрима + компактный плеер-обложка',
    widgets: { timers: true, gold: true, networth: true, alerts: true, media: true, now: false, creeps: false },
    widgetScale: 0.82,
    mediaCompact: true,
  },
];
// window sizes in overlay.rs build_widget (the content sits at the bottom of the window)
const SIZE: Record<WidgetKind, { w: number; h: number }> = {
  timers: { w: 300, h: 156 },
  now: { w: 284, h: 118 },
  gold: { w: 304, h: 184 },
  creeps: { w: 244, h: 112 },
  networth: { w: 244, h: 112 },
  alerts: { w: 468, h: 108 },
  media: { w: 336, h: 142 },
};

/** Deterministic logical window width for each widget at a given user scale.
 * Never derived from DOM getBoundingClientRect().width so flex-stretched children
 * can never create a ResizeObserver -> setSize() runaway growth loop. */
export function widgetTargetWidth(kind: WidgetKind, scale: number): number {
  const s = clampWidgetScale(scale);
  const contentBase = SIZE[kind].w - 16;
  return Math.max(214, Math.min(620, Math.round(contentBase * s) + 20));
}

interface Point { x: number; y: number }
interface Bounds { width: number; height: number }

/** Work in physical pixels: Windows monitor origins can be negative, and rounding the
 * current position to logical pixels on each resize makes a stationary widget drift. */
export function widgetResizeOrigin(
  current: Point & Bounds, target: Bounds, screen: { position: Point; size: Bounds } | null, dpi: number,
): Point {
  let x = current.x;
  let y = current.y + current.height - target.height;
  if (screen) {
    const right = screen.position.x + screen.size.width;
    const bottom = screen.position.y + screen.size.height;
    if (Math.abs(right - current.x - current.width) <= 24 * dpi) x += current.width - target.width;
    x = Math.max(screen.position.x, Math.min(right - target.width, x));
    y = Math.max(screen.position.y, Math.min(bottom - target.height, y));
  }
  return { x, y };
}
// Dota's HUD at its default scale: the minimap is about 27% of the screen height square in the
// bottom-left corner; the gold and the shop button are in the bottom-right, the same height
const HUD_BOTTOM = 0.27;
const GAP = 6;

export const widgetKind = (): WidgetKind | null => {
  const m = location.hash.match(/widget-(timers|now|gold|creeps|networth|alerts|media)/);
  return m ? (m[1] as WidgetKind) : null;
};

export const showWidget = (kind: WidgetKind, show: boolean) =>
  isTauri() ? invoke('widget_show', { label: `w-${kind}`, show }).catch(() => {}) : Promise.resolve();

export const setWidgetTestMode = (on: boolean) =>
  isTauri() ? invoke('widget_set_test_mode', { on }).catch(() => {}) : Promise.resolve();

export const snapWidget = (kind: WidgetKind) =>
  isTauri() ? invoke<boolean>('widget_snap', { label: `w-${kind}` }).catch(() => false) : Promise.resolve(false);

export async function widgetsInteractiveNow(): Promise<boolean> {
  return isTauri() ? invoke<boolean>('widgets_interactive_now') : true;
}

export function onWidgetsInteractive(cb: (on: boolean) => void): () => void {
  if (!isTauri()) return () => {};
  const un = listen<boolean>('widgets-interactive', (e) => cb(e.payload));
  return () => void un.then((f) => f());
}

/** Where a widget goes on the monitor (logical px), at Dota's default HUD. */
export function defaultPlace(kind: WidgetKind, screen: { x: number; y: number; w: number; h: number }) {
  const hud = Math.round(screen.h * HUD_BOTTOM);
  const timersY = screen.y + screen.h - hud - SIZE.timers.h - GAP;
  if (kind === 'alerts') {
    return { x: screen.x + Math.round((screen.w - SIZE.alerts.w) / 2), y: screen.y + Math.round(screen.h * 0.72) - SIZE.alerts.h };
  }
  if (kind === 'timers') return { x: screen.x + 8, y: timersY };
  if (kind === 'now') return { x: screen.x + 8, y: timersY - SIZE.now.h - GAP };
  if (kind === 'media') return { x: screen.x + 8, y: Math.max(screen.y + 44, timersY - SIZE.now.h - SIZE.media.h - 2 * GAP) };
  // over the gold panel, above the «Золото» widget: net worth, then creeps above it
  const goldY = screen.y + screen.h - hud - SIZE.gold.h - GAP;
  if (kind === 'networth') return { x: screen.x + screen.w - SIZE.networth.w - 8, y: goldY - SIZE.networth.h - GAP };
  if (kind === 'creeps') return { x: screen.x + screen.w - SIZE.creeps.w - 8, y: goldY - SIZE.networth.h - SIZE.creeps.h - 2 * GAP };
  return { x: screen.x + screen.w - SIZE.gold.w - 8, y: screen.y + screen.h - hud - SIZE.gold.h - GAP };
}

/** The first time a widget opens it is put at its place over the HUD; later the saved position stays
 * (the window-state plugin keeps it after the user drags it). */
export async function placeOnce(kind: WidgetKind): Promise<void> {
  if (!isTauri()) return;
  const key = `drafter-widget-placed-${kind}`;
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    return;
  }
  const m = await currentMonitor();
  if (!m) return;
  const f = m.scaleFactor;
  const p = defaultPlace(kind, { x: m.position.x / f, y: m.position.y / f, w: m.size.width / f, h: m.size.height / f });
  await getCurrentWindow().setPosition(new LogicalPosition(Math.round(p.x), Math.round(p.y)));
  try {
    localStorage.setItem(key, '1');
  } catch {
    /* private storage: placed again next time */
  }
}

/** «Расставить заново»: forget the saved places; each widget is put back at its default when shown. */
export function resetWidgetPlaces(): void {
  for (const k of WIDGET_KINDS) {
    try {
      localStorage.removeItem(`drafter-widget-placed-${k}`);
    } catch {
      /* ignore */
    }
  }
}

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { migrateUi, resolveLayout } from './uiMigrate.ts';
import type { Material } from '../lib/glassBackdrop';
import type { PageAnim } from '../lib/pageAnim';
import type { WidgetKind } from '../lib/widgets';

/** The sections of the settings, left to right in its nav. */
export type SettingsSection = 'account' | 'draft' | 'overlay' | 'look' | 'app';

export type Page = 'draft' | 'meta' | 'hero' | 'builds' | 'top' | 'patches' | 'grids' | 'profile' | 'settings' | 'vision';
export type Theme = 'system' | 'light' | 'dark';
export type Effect = 'none' | 'rain' | 'snow' | 'stars' | 'fog' | 'particles';
export type AppLayout = ReturnType<typeof resolveLayout>;
export type AlertEventKey = 'wisdom' | 'lotus' | 'power' | 'bounty' | 'water' | 'tormentor' | 'neutral' | 'stack' | 'night' | 'coach';

export const ALERT_EVENT_LABELS: { key: AlertEventKey; label: string; hint: string }[] = [
  { key: 'coach', label: 'Стоп-ошибки коуча', hint: 'Нет сапога после 4:30, лимит смертей, простой фарма, бесплатный обс' },
  { key: 'wisdom', label: 'Руна мудрости', hint: 'Каждые 7 мин (7:00, 14:00…)' },
  { key: 'lotus', label: 'Лотосы', hint: 'Каждые 3 мин (3:00, 6:00…)' },
  { key: 'tormentor', label: 'Терзатель', hint: '15:00 и после респавна' },
  { key: 'stack', label: 'Стак кемпа', hint: 'Сигнал на :43, тяни на :53–:55 до 35:00' },
  { key: 'power', label: 'Руны силы', hint: 'С 6:00 каждые 2 мин' },
  { key: 'bounty', label: 'Руны богатства', hint: 'Каждые 3 мин' },
  { key: 'water', label: 'Руны воды', hint: 'На 2:00 и 4:00' },
  { key: 'neutral', label: 'Нейтральные предметы', hint: 'Новые тиры в 15:00, 30:00 и 50:00' },
  { key: 'night', label: 'Смена дня и ночи', hint: 'Каждые 5 мин' },
];

export const alertEventOn = (map: Partial<Record<AlertEventKey, boolean>> | undefined, key: AlertEventKey) => map?.[key] !== false;

/** Background: a built-in gradient, a hero render from the Steam CDN, or the user's own file
 * (picture, GIF or video, in IndexedDB). */
export type Background =
  | { kind: 'preset'; id: string }
  | { kind: 'hero'; key: string }
  | { kind: 'file'; name: string; rev?: number }; // rev: a new file under the same name

interface UiState {
  past: Destination[];
  future: Destination[];
  canBack: boolean;
  canForward: boolean;
  goBack: () => void;
  goForward: () => void;
  page: Page;
  /** the hero of «Герои»: its overview, its build and top players' games show this one */
  heroPageId: number | null;
  /** the same hero (kept for old saved state and the overlay; always set with heroPageId) */
  buildHero: number | null;
  theme: Theme;
  /** App-wide customizable accent color (#rrggbb) applied to main app, overlay, and widgets. */
  accent?: string;
  background: Background;
  bgBlur: number;      // px applied to the wallpaper itself
  bgDim: number;       // 0..0.8 dark overlay over the wallpaper
  /** visible part of a picture, video or hero art (background-position, %) */
  bgPos: { x: number; y: number };
  /** check, download in the background and install on exit (lib/updates.ts) */
  autoUpdate: boolean;
  refraction: boolean; // SVG edge refraction (Chromium only): needs the live blur, see lib/glassBackdrop.ts
  /** what the panels are made of (lib/glassBackdrop.ts) */
  material: Material;
  /** Position and density of the main navigation. */
  layout: AppLayout;
  performance: boolean; // no blur, no refraction, no animations
  /** how one tab turns into another (lib/pageAnim.ts) */
  pageAnim: PageAnim;
  settingsTab: SettingsSection;   // the section open in the settings (pages/SettingsPage.tsx)
  /** cards lean towards the pointer with a glare (lib/tilt.ts) */
  tilt: boolean;
  /** interface sounds (lib/sounds.ts): on/off, volume 0..1, a tick on tab change */
  sounds: { on: boolean; volume: number; tabs: boolean };
  /** closing the main window hides it into the tray instead of quitting */
  closeToTray: boolean;
  /** Background effect over the wallpaper and its intensity (0.1..1). */
  fx: { kind: Effect; intensity: number };
  /** App icon next to the title and in the taskbar: built-in or the user's picture (IndexedDB). */
  logo: { kind: 'default' | 'file'; key?: string };
  /** Profile banner: own file (image or GIF, in IndexedDB), a hero render or a built-in gradient
   * (key = its id); x/y = visible part in %. The rest is the profile's look (ProfilePage). */
  banner: {
    kind: 'none' | 'file' | 'hero' | 'preset';
    key?: string;
    x: number;
    y: number;
    blur: number;
    dim: number;
    /** 'auto' = the banner hero's colour, else a colour */
    accent: string;
    avatar: 'round' | 'squircle' | 'hex';
    status: string;
    /** up to 5 heroes shown in the header */
    showcase: number[];
    /** which tiles the header shows */
    tiles: { games: boolean; winrate: boolean; pos: boolean; month: boolean };
  };
  /** «Оформление игры» (menu background, fonts) is unlocked: off until the user reads the warning. */
  gameMods: boolean;
  /** «Оформление»: which tool is open. */
  lookTab: 'grids' | 'configs' | 'background' | 'font' | 'packs' | 'd2pfx' | 'workshop' | 'downloads';
  /** Personal hero pool per position (1..5) and filter toggle for Drafter + Overlay. */
  myPool?: Partial<Record<1 | 2 | 3 | 4 | 5, number[]>>;
  poolOnly?: boolean;
  overlay: {
    toggle: string;      // global hotkey: show/hide
    interact: string;    // global hotkey: click-through on/off
    opacity: number;     // 0.35..1 for the whole overlay
    effect: 'acrylic' | 'tint';
    mode: 'auto' | 'draft' | 'build'; // auto: build once the match starts (GSI)
    autoPerf: boolean;   // performance mode in the overlay while a match is running
    autoShow: boolean;   // show the overlay by itself when hero selection starts (GSI)
    hints: boolean;      // in-game hints in the build mode: next item, timers, buyback (GSI)
    widgets: Partial<Record<WidgetKind, boolean>>; // small windows over the HUD in a match (lib/widgets.ts widgetOn)
    alerts?: Partial<Record<AlertEventKey, boolean>>; // per-event toggles for the above-skills alert strip (GSI)
    syncDotaBuild?: boolean; // prefer the user's active Dota 2 guide (herobuilds.cfg / .build) over Stratz
    mediaBar?: boolean; // legacy toggle kept for migration to widgets.media
    mediaCompact?: boolean; // collapse w-media to cover art until hovered
    widgetScale?: number; // global widget scale (0.65..1.35, default 0.9)
    widgetScales?: Partial<Record<WidgetKind, number>>; // per-widget scale overrides (0.65..1.35)
    testWidgets?: boolean; // show sample HUD widgets outside a match for easy arranging
    pinnedItems?: { key: string; name: string }[]; // 1-click counter items pinned to the front of the match plan
  };
  go: (page: Page) => void;
  openHero: (id: number) => void;
  openBuild: (hero: number) => void;
  /** pick the hero of «Герои» without leaving the current view (overview, build or top games) */
  pickHero: (id: number | null) => void;
  set: (patch: Partial<UiState>) => void;
}

type Destination = Pick<UiState, 'page' | 'heroPageId' | 'buildHero' | 'lookTab' | 'settingsTab'>;
function destination({ page, heroPageId, buildHero, lookTab, settingsTab }: Destination): Destination {
  return { page, heroPageId, buildHero, lookTab, settingsTab };
}
function changed(a: Destination, b: Destination) {
  return a.page !== b.page || a.heroPageId !== b.heroPageId || a.buildHero !== b.buildHero ||
    a.lookTab !== b.lookTab || a.settingsTab !== b.settingsTab;
}

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      past: [], future: [], canBack: false, canForward: false,
      goBack: () => set((s) => s.past.length ? {
        ...s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [...s.future, destination(s)],
        canBack: s.past.length > 1, canForward: true,
      } : s),
      goForward: () => set((s) => s.future.length ? {
        ...s.future[s.future.length - 1], past: [...s.past, destination(s)], future: s.future.slice(0, -1),
        canBack: true, canForward: s.future.length > 1,
      } : s),
      page: 'draft',
      heroPageId: null,
      buildHero: null,
      theme: 'dark',
      accent: '#4c8dff',
      background: { kind: 'preset', id: 'night' },
      bgBlur: 0,
      bgDim: 0.15,
      bgPos: { x: 50, y: 30 },
      autoUpdate: true,
      refraction: false,
      material: 'glass',
      layout: 'top',
      performance: false,
      pageAnim: 'rise',
      settingsTab: 'account',
      tilt: true,
      sounds: { on: true, volume: 0.5, tabs: false },
      closeToTray: false,
      logo: { kind: 'default' },
      fx: { kind: 'none', intensity: 0.5 },
      banner: {
        kind: 'none', x: 50, y: 30, blur: 0, dim: 0.35, accent: 'auto', avatar: 'squircle', status: '', showcase: [],
        tiles: { games: true, winrate: true, pos: true, month: true },
      },
      gameMods: false,
      lookTab: 'grids',
      overlay: { toggle: 'Ctrl+Shift+M', interact: 'Ctrl+Shift+N', opacity: 0.94, effect: 'acrylic', mode: 'auto', autoPerf: true, autoShow: true, hints: true, widgets: { timers: true, now: true, gold: true }, syncDotaBuild: true },
      go: (page) => get().set({ page }),
      openHero: (id) => get().set({ page: 'hero', heroPageId: id, buildHero: id }),
      openBuild: (hero) => get().set({ page: 'builds', heroPageId: hero, buildHero: hero }),
      pickHero: (id) => get().set({ heroPageId: id, buildHero: id }),
      set: (patch) => set((s) => changed(s, { ...s, ...patch }) ? {
        ...patch, past: [...s.past.slice(-48), destination(s)], future: [], canBack: true, canForward: false,
      } : patch),
    }),
    {
      name: 'drafter-ui',
      partialize: ({ past, future, canBack, canForward, ...saved }) => saved,
      // 3: the live refraction is off by default (it re-blurs the wallpaper every frame and
      // flickered in WebView2); the blurred wallpaper is made once instead (lib/glassBackdrop.ts)
      // 6: «Чёткий» (dota) material removed -> defaults to liquid glass
      version: 6,
      // v1 had no overlay settings: keep everything else, take the defaults for the new block
      migrate: (old, version) => migrateUi(old, version) as UiState,
      merge: (persisted, current) => keepUnchanged({
        ...current,
        ...(persisted as Partial<UiState>),
        layout: resolveLayout((persisted as Partial<UiState>)?.layout ?? current.layout),
        overlay: { ...current.overlay, ...((persisted as Partial<UiState>)?.overlay ?? {}) },
        banner: { ...current.banner, ...((persisted as Partial<UiState>)?.banner ?? {}) },
        fx: { ...current.fx, ...((persisted as Partial<UiState>)?.fx ?? {}) },
        sounds: { ...current.sounds, ...((persisted as Partial<UiState>)?.sounds ?? {}) },
        bgPos: { ...current.bgPos, ...((persisted as Partial<UiState>)?.bgPos ?? {}) },
      }, current),
    },
  ),
);

/**
 * Rehydrating (the other window saved its settings) builds new objects for every block: keep the
 * old ones where nothing changed, so effects depending on e.g. the background don't re-run (the
 * wallpaper video restarted on every step of the overlay's opacity slider).
 */
function keepUnchanged(next: UiState, prev: UiState): UiState {
  const out = next as unknown as Record<string, unknown>;
  const old = prev as unknown as Record<string, unknown>;
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (v !== null && typeof v === 'object' && v !== old[k] && JSON.stringify(v) === JSON.stringify(old[k])) out[k] = old[k];
  }
  return next;
}

// Both windows share localStorage: when one changes settings, the other picks them up.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === 'drafter-ui') void useUi.persist.rehydrate();
  });
}

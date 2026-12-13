/** The widget windows over the game: small glass blocks at the minimap and the gold panel, shown in
 * a match. Clicks go through them into the game; while the overlay is open and managed (its
 * click-through off) they can be dragged and their buttons pressed. */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '@tauri-apps/api/core';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';

import { useSettingsFromOtherWindow } from '../api/hooks';
import { computeAlerts } from '../lib/alerts';
import { onOverlayStatus, overlayStatus } from '../lib/overlay';
import { applyAccent } from '../lib/accent';
import { useResolvedTheme } from '../lib/theme';
import { Check, LayoutGrid } from '../components/glyphs';
import {
  clampWidgetScale,
  onWidgetsInteractive,
  placeOnce,
  setWidgetTestMode,
  showWidget,
  snapWidget,
  WIDGET_KINDS,
  WIDGET_NAMES,
  WIDGET_PRESETS,
  WIDGET_SHORT,
  widgetOn,
  widgetScaleOf,
  widgetTargetWidth,
  widgetsInteractiveNow,
  type WidgetKind,
} from '../lib/widgets';
import { play } from '../lib/sounds';
import { useDraft } from '../state/draft';
import { startSync } from '../state/sync';
import { alertEventOn, useUi, type AlertEventKey } from '../state/ui';
import { BuybackHud, CreepsHud, DotaTimersHud, GoldHud, NetworthHud, NightHud, WinBar } from './HudBits';
import { SkillAnnounce, useSmoothClock } from './InGame';
import { useBuildPlan, useGameLive, type GameLive, type PlanItem } from './live';
import { MediaWidget } from './MediaBar';

/** Realistic sample GSI payload used in «Тестовый режим HUD» so widgets can be arranged & scaled outside a match. */
const MOCK_LIVE: GameLive = {
  live: {
    clock: 85,
    gold: 435,
    gpm: 540,
    daytime: true,
    paused: false,
    has_items: true,
    has_abilities: true,
    neutral: null,
    alive: true,
    respawn: 0,
  },
  timers: [
    { key: 'water', name: 'Руна воды', in: 35, period: 120 },
    { key: 'bounty', name: 'Руны богатства', in: 95, period: 180 },
    { key: 'lotus', name: 'Лотосы', in: 95, period: 180 },
    { key: 'night', name: 'Ночь', in: 215, period: 300 },
    { key: 'wisdom', name: 'Руны мудрости', in: 335, period: 420 },
  ],
  neutral_tier: { tier: 1, ago: 85, next: 2, in: 815 },
  objectives: {
    roshan: { source: 'none', state: 'alive', in: null, aegis: null, pit: 'bottom' },
    tormentor: { source: 'none', state: 'dead', in: 815, side: 'dire' },
    night: false,
  },
  next: { key: 'bottle', name: 'Bottle', cost: 675, left: 675, missing: 240, ready: false, have: [] },
  buyback: { cost: 420, enough: true, missing: 0, cooldown: 0 },
  pace: {
    last_hits: { minute: 10, last_hits: 58, per_min: 5.8, median: 51, expected: 51, percentile: 0.72, few: false },
    networth: { minute: 10, now: 4850, top: 4430, diff: 420, ratio: 1.09, games: 40, estimated: false, verdict: 'good' },
  },
};

const MOCK_PLAN: PlanItem[] = [{ key: 'bottle', name: 'Bottle', minute: 2.0, top: true }];

export function WidgetApp({ kind }: { kind: WidgetKind }) {
  const [ready, setReady] = useState(false);
  const [edit, setEdit] = useState(false);
  const ov = useUi((s) => s.overlay);
  const accent = useUi((s) => s.accent);
  const opacity = ov.opacity;
  const testMode = !!ov.testWidgets;
  const scale = widgetScaleOf(ov, kind);
  const theme = useResolvedTheme(useUi((s) => s.theme));
  const box = useRef<HTMLDivElement>(null);
  useSettingsFromOtherWindow();
  const targetW = widgetTargetWidth(kind, scale);
  const baseMinH = kind === 'media' && ov.mediaCompact ? Math.round(104 * scale) : 0;
  useFitToContent(box, targetW, scale, baseMinH);
  useMagneticSnap(kind, edit);
  useEffect(() => {
    document.documentElement.classList.add('is-overlay', 'is-widget');
    document.documentElement.dataset.theme = theme;
    applyAccent(accent, theme === 'light');
  }, [theme, accent]);
  useEffect(() => {
    const stopSync = startSync(() => setReady(true), () => {});
    void widgetsInteractiveNow().then(setEdit);
    void placeOnce(kind);
    // «Расставить заново» clears the saved place: it is put back the next time the widget shows
    const onShow = () => document.visibilityState === 'visible' && void placeOnce(kind);
    document.addEventListener('visibilitychange', onShow);
    const un = onWidgetsInteractive(setEdit);
    return () => {
      stopSync();
      document.removeEventListener('visibilitychange', onShow);
      un();
    };
  }, [kind]);
  const startDrag = (e: React.PointerEvent) => {
    // drag by any empty part of the widget or header bar while managing (buttons & sliders keep their clicks)
    if (edit && isTauri() && !(e.target as HTMLElement).closest('button, input')) void getCurrentWindow().startDragging();
  };
  const stepScale = (delta: number | null) => {
    const ui = useUi.getState();
    const cur = widgetScaleOf(ui.overlay, kind);
    const nextScales = { ...(ui.overlay.widgetScales ?? {}) };
    if (delta === null) {
      delete nextScales[kind];
    } else {
      nextScales[kind] = clampWidgetScale(cur + delta);
    }
    ui.set({ overlay: { ...ui.overlay, widgetScales: nextScales } });
  };
  return (
    <div className={`wg wg--${kind} ${edit ? 'is-edit' : ''}`} style={{ opacity }}>
      <div className="wg__edit" aria-hidden={!edit} onPointerDown={startDrag}>
        <span className="wg__edit-lbl">тяни · {WIDGET_SHORT[kind].toLowerCase()}</span>
        <span className="wg__edit-r">
          <button type="button" className="wg__sc" tabIndex={edit ? 0 : -1} title="Уменьшить виджет" onClick={() => stepScale(-0.05)}>
            −
          </button>
          <button
            type="button"
            className="wg__sc wg__sc--val"
            tabIndex={edit ? 0 : -1}
            title="Сбросить масштаб этого виджета"
            onClick={() => stepScale(null)}
          >
            {Math.round(scale * 100)}%
          </button>
          <button type="button" className="wg__sc" tabIndex={edit ? 0 : -1} title="Увеличить виджет" onClick={() => stepScale(0.05)}>
            +
          </button>
          <button
            type="button"
            className="wg__hide"
            tabIndex={edit ? 0 : -1}
            title="Убрать этот виджет (вернуть: «Виджеты» в оверлее или в настройках)"
            onClick={() => {
              const ui = useUi.getState();
              ui.set({ overlay: { ...ui.overlay, widgets: { ...ui.overlay.widgets, [kind]: false } } });
            }}
          >
            ×
          </button>
        </span>
      </div>
      <div ref={box} className="wg__box" style={{ zoom: scale } as CSSProperties} onPointerDown={startDrag}>
        {(ready || testMode) &&
          (kind === 'timers' ? (
            <TimersWidget testMode={testMode} />
          ) : kind === 'now' ? (
            <NowWidget testMode={testMode} />
          ) : kind === 'creeps' ? (
            <CreepsWidget edit={edit} testMode={testMode} />
          ) : kind === 'networth' ? (
            <NetworthWidget edit={edit} testMode={testMode} />
          ) : kind === 'alerts' ? (
            <AlertsWidget edit={edit || testMode} />
          ) : kind === 'media' ? (
            <MediaWidget />
          ) : (
            <GoldWidget testMode={testMode} />
          ))}
      </div>
    </div>
  );
}

/** The window takes the content's scaled height and grows upward: its bottom edge stays where it was
 * put (over the HUD's top), so longer content never covers the minimap or the gold panel.
 * Reserves fixed top headroom for the floating `.wg__edit` pill so toggling edit mode NEVER
 * resizes or jumps the widget window. */
function useFitToContent(box: React.RefObject<HTMLDivElement | null>, targetWidth: number, scale = 1, minHeight = 0) {
  useEffect(() => {
    const el = box.current;
    if (!el || !isTauri()) return;
    const w = getCurrentWindow();
    let busy = false;
    let want: { w: number; h: number } | null = null;
    const fit = async () => {
      if (busy) return;
      busy = true;
      try {
        while (want) {
          const target = want;
          want = null;
          const [size, pos, f] = await Promise.all([w.innerSize(), w.outerPosition(), w.scaleFactor()]);
          const curH = Math.round(size.height / f);
          const curW = Math.round(size.width / f);
          const nextW = target.w;
          const hChanged = Math.abs(curH - target.h) >= 3;
          const wChanged = Math.abs(curW - nextW) >= 4;
          if (!hChanged && !wChanged) continue;
          const bottom = pos.y / f + curH;
          const nextY = Math.max(4, Math.round(bottom - target.h));
          await w.setSize(new LogicalSize(nextW, target.h));
          if (hChanged) {
            await w.setPosition(new LogicalPosition(Math.round(pos.x / f), nextY));
          }
        }
      } finally {
        busy = false;
      }
    };
    let rafId = 0;
    const measure = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const rect = el.getBoundingClientRect();
        const h = Math.max(rect.height, el.scrollHeight * scale, minHeight);
        // 30px top padding (floating edit pill headroom) + 8px bottom padding; strictly capped
        want = { w: targetWidth, h: Math.min(520, Math.max(76, Math.ceil(h) + 40)) };
        void fit();
      });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    const t1 = setTimeout(measure, 160);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      clearTimeout(t1);
    };
  }, [box, targetWidth, scale, minHeight]);
}

function TimersWidget({ testMode }: { testMode: boolean }) {
  const { hero, pos } = useBuildPlan();
  const q = useGameLive([], [], pos);
  const g = q.data?.live ? q.data : testMode ? MOCK_LIVE : null;
  const { sub } = useSmoothClock(q.data?.live?.clock, !!q.data?.live?.paused);
  if (!g?.live) return null;
  return <DotaTimersHud g={g} elapsed={q.data?.live ? sub : 0} hero={hero} pos={pos} />;
}

function NowWidget({ testMode }: { testMode: boolean }) {
  const { req, hero, plan, skillOrder, ab, pos } = useBuildPlan();
  const q = useGameLive(plan, skillOrder, pos);
  const g = q.data?.live ? q.data : testMode ? MOCK_LIVE : null;
  const { sub } = useSmoothClock(q.data?.live?.clock, !!q.data?.live?.paused);
  if (!g?.live) return null;
  return (
    <>
      <SkillAnnounce s={g.skill} order={skillOrder} ab={ab} />
      <div className="hud-line">
        <WinBar req={req} />
        <NightHud g={g} me={hero} enemies={req.enemies} elapsed={q.data?.live ? sub : 0} />
      </div>
    </>
  );
}

function GoldWidget({ testMode }: { testMode: boolean }) {
  const { plan, skillOrder, pos } = useBuildPlan();
  const live = useGameLive(plan, skillOrder, pos).data;
  const g = live?.live ? live : testMode ? MOCK_LIVE : null;
  if (!g?.live) return null;
  return (
    <>
      <GoldHud g={g} plan={live?.live ? plan : MOCK_PLAN} />
      <div className="hud-line">
        <BuybackHud g={g} />
      </div>
    </>
  );
}

/** Last hits now against what is usual on the hero at this minute (OpenDota benchmarks, pace.py). */
function CreepsWidget({ edit, testMode }: { edit: boolean; testMode: boolean }) {
  const { plan, skillOrder, pos } = useBuildPlan();
  const g = useGameLive(plan, skillOrder, pos).data;
  const lh = g?.live ? g.pace?.last_hits : testMode ? MOCK_LIVE.pace?.last_hits : null;
  if (lh) return <CreepsHud lh={lh} />;
  return edit ? <span className="small muted">{pos > 3 ? 'для кор-ролей (1–3)' : 'появится с 4-й мин'}</span> : null;
}

/** Net worth now against the top players of the hero at this minute (pace.py). */
function NetworthWidget({ edit, testMode }: { edit: boolean; testMode: boolean }) {
  const { plan, skillOrder, pos } = useBuildPlan();
  const g = useGameLive(plan, skillOrder, pos).data;
  const nw = g?.live ? g.pace?.networth : testMode ? MOCK_LIVE.pace?.networth : null;
  if (nw) return <NetworthHud nw={nw} />;
  return edit ? <span className="small muted">появится с 4-й мин</span> : null;
}

/** Magnetic snapping: once dragging stops in edit mode, aligns edges to screen borders and nearby widgets. */
function useMagneticSnap(kind: WidgetKind, edit: boolean) {
  useEffect(() => {
    if (!edit || !isTauri()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let ignoreUntil = 0;
    const un = getCurrentWindow().onMoved(() => {
      if (Date.now() < ignoreUntil) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        ignoreUntil = Date.now() + 350;
        void snapWidget(kind);
      }, 170);
    });
    return () => {
      if (timer) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, [kind, edit]);
}

/** Floating alert strip right above Dota's skill bar: pops up cleanly before water/power/bounty/
 * wisdom runes, lotuses, tormentor, neutral tiers (2–4), night, and the exact :53–:55 camp stack
 * pull window using a monotonic GSI clock (zero backwards countdowns or duplicate chimes). */
function AlertsWidget({ edit }: { edit: boolean }) {
  const { pos } = useBuildPlan();
  const q = useGameLive([], [], pos);
  const sounds = useUi((s) => s.sounds);
  const alertPrefs = useUi((s) => s.overlay.alerts);
  const chimed = useRef<Set<string>>(new Set());
  const g = q.data;
  const paused = !!g?.live?.paused;
  const { clock, sub } = useSmoothClock(g?.live?.clock, paused);
  const allow = (k: AlertEventKey) => alertEventOn(alertPrefs, k);

  const tormentor = g?.objectives?.tormentor
    ? {
        ...g.objectives.tormentor,
        in: g.objectives.tormentor.in != null ? Math.max(0, g.objectives.tormentor.in - sub) : null,
      }
    : null;

  const mapAlerts =
    g?.live && clock != null
      ? computeAlerts({ clock, daytime: g.live.daytime, paused, tormentor }, allow)
      : [];
  const spikeAlerts =
    g?.live && g.spikes?.length
      ? g.spikes.slice(0, Math.max(0, 3 - mapAlerts.length)).map((sp) => ({
          id: `spike-${sp.id}`,
          label: sp.title,
          time: sp.kind === 'power' ? 'ПИК' : 'ВНИМ',
          color: sp.kind === 'power' ? '#5ee69c' : '#ffcf5a',
          urgent: sp.kind === 'power',
          priority: 10,
        }))
      : [];
  const alerts = [...mapAlerts, ...spikeAlerts].slice(0, 3);

  const alertKey = alerts.map((a) => a.id).join(',');
  useEffect(() => {
    if (!sounds.on || !alerts.length) return;
    let ring = false;
    for (const a of alerts) {
      if (!chimed.current.has(a.id)) {
        chimed.current.add(a.id);
        ring = true;
      }
    }
    if (chimed.current.size > 80) chimed.current.clear();
    if (ring) play('done', sounds.volume * 0.6);
  }, [alertKey, sounds.on, sounds.volume]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = alerts.length
    ? alerts
    : edit
      ? [
          { id: 'preview-stack', label: 'Стак кемпа', time: 'тяни!', color: '#ffd166', urgent: true, priority: 0 },
          { id: 'preview-water', label: 'Руна воды', time: '0:12', color: '#4fb3ff', priority: 1 },
        ]
      : [];

  return (
    <div className="wg-alerts">
      <AnimatePresence initial={false}>
        {items.map((a) => (
          <motion.span
            key={a.id}
            className={`wg-alert ${a.urgent ? 'is-urgent' : ''}`}
            style={{ '--ac': a.color } as React.CSSProperties}
            initial={{ opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.92 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            <i />
            <b>{a.label}</b>
            <span>{a.time}</span>
          </motion.span>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** The overlay's «Виджеты» button: turn each widget on or off right in the game.
 * Rendered via portal to document.body so it sits cleanly above `.ov__body` and receives every click. */
export function WidgetsMenu() {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; right: number }>({ top: 52, right: 12 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const on = useUi((s) => s.overlay.widgets);
  const legacyMediaBar = useUi((s) => s.overlay.mediaBar);
  const testWidgets = useUi((s) => !!s.overlay.testWidgets);
  const globalScale = useUi((s) => s.overlay.widgetScale ?? 0.9);
  const isOn = (k: WidgetKind) => (k === 'media' && on?.media === undefined ? legacyMediaBar !== false : widgetOn(on, k));

  const toggle = (k: WidgetKind) => {
    const ui = useUi.getState();
    const cur = k === 'media' && ui.overlay.widgets?.media === undefined ? ui.overlay.mediaBar !== false : widgetOn(ui.overlay.widgets, k);
    ui.set({ overlay: { ...ui.overlay, widgets: { ...ui.overlay.widgets, [k]: !cur } } });
  };
  const setTest = (next: boolean) => {
    const ui = useUi.getState();
    ui.set({ overlay: { ...ui.overlay, testWidgets: next } });
  };
  const setScale = (val: number) => {
    const ui = useUi.getState();
    ui.set({ overlay: { ...ui.overlay, widgetScale: clampWidgetScale(val), widgetScales: {} } });
  };
  const applyPreset = (p: (typeof WIDGET_PRESETS)[number]) => {
    const ui = useUi.getState();
    ui.set({
      overlay: {
        ...ui.overlay,
        widgets: { ...p.widgets },
        widgetScale: p.widgetScale,
        widgetScales: {},
        mediaCompact: p.mediaCompact,
      },
    });
  };

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      setCoords({
        top: Math.round(r.bottom + 8),
        right: Math.max(8, Math.round(window.innerWidth - r.right)),
      });
    };
    place();
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  return (
    <div className="ov-wmenu">
      <button
        ref={btnRef}
        type="button"
        className={`ov-round ${open ? 'is-on' : ''}`}
        title="Виджеты поверх игры: добавить или убрать"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        <LayoutGrid size={15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="ov-wmenu__list"
            role="menu"
            style={{ top: coords.top, right: coords.right }}
          >
            <span className="ov-wmenu__title">Виджеты поверх игры</span>
            {WIDGET_KINDS.map((k) => {
              const checked = isOn(k);
              return (
                <label key={k} className={`ov-wmenu__row ${checked ? 'is-on' : ''}`} title={WIDGET_NAMES[k]}>
                  <input type="checkbox" checked={checked} onChange={() => toggle(k)} />
                  <span>{WIDGET_SHORT[k]}</span>
                </label>
              );
            })}
            <div className="ov-wmenu__sec">
              <div className="ov-wmenu__scale">
                <span>Размер</span>
                <input
                  type="range"
                  min={65}
                  max={125}
                  step={5}
                  value={Math.round(globalScale * 100)}
                  onChange={(e) => setScale(Number(e.target.value) / 100)}
                />
                <b>{Math.round(globalScale * 100)}%</b>
              </div>
              <div className="ov-wmenu__presets">
                {WIDGET_PRESETS.map((p) => (
                  <button key={p.id} type="button" className="ov-wmenu__pill" title={p.hint} onClick={() => applyPreset(p)}>
                    {p.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`ov-wmenu__test ${testWidgets ? 'is-on' : ''}`}
                onClick={() => setTest(!testWidgets)}
              >
                {testWidgets ? (
                  <>
                    <Check size={11} /> Выключить тест HUD
                  </>
                ) : (
                  'Расставить вне матча (тест)'
                )}
              </button>
            </div>
            <span className="ov-wmenu__hint">Тяни виджет за верхнюю полоску; масштаб каждого меняется кнопками − / +.</span>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** In the overlay page (mounted ONCE at top-level, even hidden): shows the enabled widgets
 * while a match runs (or during «Тестовый режим HUD»), deduplicated so rapid state flips never
 * spawn duplicate widget windows. */
export function WidgetsController() {
  const phase = useDraft((s) => s.phase);
  const on = useUi((s) => s.overlay.widgets);
  const hints = useUi((s) => s.overlay.hints);
  const legacyMediaBar = useUi((s) => s.overlay.mediaBar);
  const testWidgets = useUi((s) => !!s.overlay.testWidgets);
  const [ovVisible, setOvVisible] = useState(false);
  const lastShown = useRef<Partial<Record<WidgetKind, boolean>>>({});

  useEffect(() => {
    void overlayStatus().then((s) => setOvVisible(s.visible));
    return onOverlayStatus((s) => setOvVisible(s.visible));
  }, []);

  // Automatically turn off Test HUD preview when a real match starts, and clear old match item pins on new draft
  useEffect(() => {
    const ui = useUi.getState();
    if (phase === 'game' && testWidgets) {
      ui.set({ overlay: { ...ui.overlay, testWidgets: false } });
    }
    if (phase === 'draft' && ui.overlay.pinnedItems?.length) {
      ui.set({ overlay: { ...ui.overlay, pinnedItems: [] } });
    }
  }, [phase, testWidgets]);

  useEffect(() => {
    void setWidgetTestMode(testWidgets && phase !== 'game');
  }, [testWidgets, phase]);

  useEffect(() => {
    for (const k of WIDGET_KINDS) {
      const enabled = k === 'media' && on?.media === undefined ? legacyMediaBar !== false : widgetOn(on, k);
      const show =
        k === 'media'
          ? enabled && (testWidgets || phase === 'game' || phase === 'draft' || ovVisible)
          : enabled && (testWidgets || (phase === 'game' && hints));
      if (lastShown.current[k] === show) continue;
      lastShown.current[k] = show;
      void showWidget(k, show);
    }
  }, [phase, on, hints, legacyMediaBar, ovVisible, testWidgets]);

  useEffect(
    () => () => {
      void setWidgetTestMode(false);
      WIDGET_KINDS.forEach((k) => {
        lastShown.current[k] = false;
        void showWidget(k, false);
      });
    },
    [],
  );
  return null;
}

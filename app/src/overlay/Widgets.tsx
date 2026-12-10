/** The widget windows over the game: small glass blocks at the minimap and the gold panel, shown in
 * a match. Clicks go through them into the game; while the overlay is open and managed (its
 * click-through off) they can be dragged and their buttons pressed. */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '@tauri-apps/api/core';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';

import { useSettingsFromOtherWindow } from '../api/hooks';
import { computeAlerts } from '../lib/alerts';
import { onOverlayStatus, overlayStatus } from '../lib/overlay';
import { useResolvedTheme } from '../lib/theme';
import { LayoutGrid } from '../components/glyphs';
import { onWidgetsInteractive, placeOnce, showWidget, snapWidget, WIDGET_KINDS, WIDGET_NAMES, WIDGET_SHORT, widgetOn, widgetsInteractiveNow, type WidgetKind } from '../lib/widgets';
import { play } from '../lib/sounds';
import { useDraft } from '../state/draft';
import { startSync } from '../state/sync';
import { alertEventOn, useUi, type AlertEventKey } from '../state/ui';
import { BuybackHud, CreepsHud, GoldHud, NetworthHud, NeutralHud, NightHud, ObjectivesHud, TimersHud, WinBar } from './HudBits';
import { SkillAnnounce, useSmoothClock } from './InGame';
import { useBuildPlan, useGameLive } from './live';
import { MediaWidget } from './MediaBar';

export function WidgetApp({ kind }: { kind: WidgetKind }) {
  const [ready, setReady] = useState(false);
  const [edit, setEdit] = useState(false);
  const opacity = useUi((s) => s.overlay.opacity);
  const theme = useResolvedTheme(useUi((s) => s.theme));
  const box = useRef<HTMLDivElement>(null);
  useSettingsFromOtherWindow();
  useFitToContent(box);
  useMagneticSnap(kind, edit);
  useEffect(() => {
    document.documentElement.classList.add('is-overlay', 'is-widget');
    document.documentElement.dataset.theme = theme;
  }, [theme]);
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
    // drag by any empty part of the widget or header bar while managing (buttons keep their clicks)
    if (edit && isTauri() && !(e.target as HTMLElement).closest('button')) void getCurrentWindow().startDragging();
  };
  return (
    <div className={`wg wg--${kind} ${edit ? 'is-edit' : ''}`} style={{ opacity }}>
      <div className="wg__edit" aria-hidden={!edit} onPointerDown={startDrag}>
        <span>перетащи · {WIDGET_SHORT[kind].toLowerCase()}</span>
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
      </div>
      <div ref={box} className="wg__box" onPointerDown={startDrag}>
        {ready &&
          (kind === 'timers' ? (
            <TimersWidget />
          ) : kind === 'now' ? (
            <NowWidget />
          ) : kind === 'creeps' ? (
            <CreepsWidget edit={edit} />
          ) : kind === 'networth' ? (
            <NetworthWidget edit={edit} />
          ) : kind === 'alerts' ? (
            <AlertsWidget edit={edit} />
          ) : kind === 'media' ? (
            <MediaWidget />
          ) : (
            <GoldWidget />
          ))}
      </div>
    </div>
  );
}

/** The window takes the content's height and grows upward: its bottom edge stays where it was
 * put (over the HUD's top), so longer content never covers the minimap or the gold panel.
 * Reserves fixed top headroom for the floating `.wg__edit` pill so toggling edit mode NEVER
 * resizes or jumps the widget window. */
function useFitToContent(box: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = box.current;
    if (!el || !isTauri()) return;
    const w = getCurrentWindow();
    let busy = false;
    let want = 0;
    const fit = async () => {
      if (busy) return;
      busy = true;
      try {
        while (want) {
          const h = want;
          want = 0;
          const [size, pos, f] = await Promise.all([w.innerSize(), w.outerPosition(), w.scaleFactor()]);
          const cur = size.height / f;
          if (Math.abs(cur - h) < 3) continue;
          const bottom = pos.y / f + cur;
          const nextY = Math.max(4, Math.round(bottom - h));
          await w.setSize(new LogicalSize(Math.ceil(size.width / f), h));
          await w.setPosition(new LogicalPosition(Math.round(pos.x / f), nextY));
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
        const h = Math.max(el.offsetHeight, el.scrollHeight);
        // 30px top padding (floating edit pill headroom) + 8px bottom padding
        want = Math.max(76, Math.ceil(h) + 40);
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
  }, [box]);
}

function TimersWidget() {
  const { hero, pos } = useBuildPlan();
  const q = useGameLive([], [], pos);
  const g = q.data;
  const { sub } = useSmoothClock(g?.live?.clock, !!g?.live?.paused);
  if (!g?.live) return null;
  return (
    <>
      <TimersHud g={g} max={6} elapsed={sub} />
      <div className="hud-line">
        {g.neutral_tier && <NeutralHud t={g.neutral_tier} hero={hero} pos={pos} held={g.live.neutral ?? null} />}
        {g.objectives && <ObjectivesHud o={g.objectives} />}
      </div>
    </>
  );
}

function NowWidget() {
  const { req, hero, plan, skillOrder, ab, pos } = useBuildPlan();
  const q = useGameLive(plan, skillOrder, pos);
  const g = q.data;
  const { sub } = useSmoothClock(g?.live?.clock, !!g?.live?.paused);
  if (!g?.live) return null;
  return (
    <>
      <SkillAnnounce s={g.skill} order={skillOrder} ab={ab} />
      <div className="hud-line">
        <WinBar req={req} />
        <NightHud g={g} me={hero} enemies={req.enemies} elapsed={sub} />
      </div>
    </>
  );
}

function GoldWidget() {
  const { plan, skillOrder, pos } = useBuildPlan();
  const g = useGameLive(plan, skillOrder, pos).data;
  if (!g?.live) return null;
  return (
    <>
      <GoldHud g={g} plan={plan} />
      <div className="hud-line">
        <BuybackHud g={g} />
      </div>
    </>
  );
}

/** Last hits now against what is usual on the hero at this minute (OpenDota benchmarks, pace.py). */
function CreepsWidget({ edit }: { edit: boolean }) {
  const { plan, skillOrder, pos } = useBuildPlan();
  const g = useGameLive(plan, skillOrder, pos).data;
  if (g?.live && g.pace?.last_hits) return <CreepsHud lh={g.pace.last_hits} />;
  return edit ? <span className="small muted">{pos > 3 ? 'для кор-ролей (1–3)' : 'появится с 4-й мин'}</span> : null;
}

/** Net worth now against the top players of the hero at this minute (pace.py). */
function NetworthWidget({ edit }: { edit: boolean }) {
  const { plan, skillOrder, pos } = useBuildPlan();
  const g = useGameLive(plan, skillOrder, pos).data;
  if (g?.live && g.pace?.networth) return <NetworthHud nw={g.pace.networth} />;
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

  const alerts =
    g?.live && clock != null
      ? computeAlerts({ clock, daytime: g.live.daytime, paused, tormentor }, allow)
      : [];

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
  const isOn = (k: WidgetKind) => (k === 'media' && on?.media === undefined ? legacyMediaBar !== false : widgetOn(on, k));

  const toggle = (k: WidgetKind) => {
    const ui = useUi.getState();
    const cur = k === 'media' && ui.overlay.widgets?.media === undefined ? ui.overlay.mediaBar !== false : widgetOn(ui.overlay.widgets, k);
    ui.set({ overlay: { ...ui.overlay, widgets: { ...ui.overlay.widgets, [k]: !cur } } });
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
            <span className="ov-wmenu__hint">Передвинуть: выключи сквозные клики и тяни виджет мышью.</span>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** In the overlay page (always loaded, even hidden): shows the enabled widgets while a match runs
 * (and keeps the standalone «Плеер» widget up whenever the overlay is open or during draft/match). */
export function WidgetsController() {
  const phase = useDraft((s) => s.phase);
  const on = useUi((s) => s.overlay.widgets);
  const hints = useUi((s) => s.overlay.hints);
  const legacyMediaBar = useUi((s) => s.overlay.mediaBar);
  const [ovVisible, setOvVisible] = useState(false);

  useEffect(() => {
    void overlayStatus().then((s) => setOvVisible(s.visible));
    return onOverlayStatus((s) => setOvVisible(s.visible));
  }, []);

  useEffect(() => {
    for (const k of WIDGET_KINDS) {
      const enabled = k === 'media' && on?.media === undefined ? legacyMediaBar !== false : widgetOn(on, k);
      const show =
        k === 'media'
          ? enabled && (phase === 'game' || phase === 'draft' || ovVisible)
          : phase === 'game' && hints && enabled;
      void showWidget(k, show);
    }
  }, [phase, on, hints, legacyMediaBar, ovVisible]);

  useEffect(() => () => WIDGET_KINDS.forEach((k) => void showWidget(k, false)), []);
  return null;
}

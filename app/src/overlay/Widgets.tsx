/** The widget windows over the game: small glass blocks at the minimap and the gold panel, shown in
 * a match. Clicks go through them into the game; while the overlay is open and managed (its
 * click-through off) they can be dragged and their buttons pressed. */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogicalPosition, LogicalSize } from '@tauri-apps/api/dpi';

import { useSettingsFromOtherWindow } from '../api/hooks';
import { onOverlayStatus, overlayStatus } from '../lib/overlay';
import { useResolvedTheme } from '../lib/theme';
import { LayoutGrid } from '../components/glyphs';
import { onWidgetsInteractive, placeOnce, showWidget, snapWidget, WIDGET_KINDS, WIDGET_NAMES, WIDGET_SHORT, widgetOn, widgetsInteractiveNow, type WidgetKind } from '../lib/widgets';
import { play } from '../lib/sounds';
import { useDraft } from '../state/draft';
import { startSync } from '../state/sync';
import { alertEventOn, useUi, type AlertEventKey } from '../state/ui';
import { BuybackHud, CreepsHud, GoldHud, NetworthHud, NeutralHud, NightHud, ObjectivesHud, TimersHud, WinBar } from './HudBits';
import { mmss, SkillAnnounce, useElapsed } from './InGame';
import { useBuildPlan, useGameLive } from './live';
import { MediaWidget } from './MediaBar';

export function WidgetApp({ kind }: { kind: WidgetKind }) {
  const [ready, setReady] = useState(false);
  const [edit, setEdit] = useState(false);
  const opacity = useUi((s) => s.overlay.opacity);
  const theme = useResolvedTheme(useUi((s) => s.theme));
  const box = useRef<HTMLDivElement>(null);
  useSettingsFromOtherWindow();
  useFitToContent(box, edit);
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
  return (
    <div className={`wg wg--${kind} ${edit ? 'is-edit' : ''}`} style={{ opacity }}>
      <div
        ref={box}
        className="wg__box"
        onPointerDown={(e) => {
          // drag by any empty part of the box while managing (buttons keep their clicks)
          if (edit && isTauri() && !(e.target as HTMLElement).closest('button')) void getCurrentWindow().startDragging();
        }}
      >
        {edit && (
          <span className="wg__edit">
            перетащи · {WIDGET_SHORT[kind].toLowerCase()}
            <button
              className="wg__hide"
              title="Убрать этот виджет (вернуть: «Виджеты» в оверлее или в настройках)"
              onClick={() => {
                const ui = useUi.getState();
                ui.set({ overlay: { ...ui.overlay, widgets: { ...ui.overlay.widgets, [kind]: false } } });
              }}
            >
              ×
            </button>
          </span>
        )}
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
 * Uses offsetHeight (immune to CSS transforms) + generous DPI margin and clamps y >= 4 so the
 * top edge never clips off-screen. */
function useFitToContent(box: React.RefObject<HTMLDivElement | null>, edit: boolean) {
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
          if (Math.abs(cur - h) < 2) continue;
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
        want = Math.max(48, Math.ceil(h) + 18);
        void fit();
      });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // Re-measure right after window-state restore and after edit mode toggles
    measure();
    const t1 = setTimeout(measure, 120);
    const t2 = setTimeout(measure, 450);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [box, edit]);
}

function TimersWidget() {
  const { hero, pos } = useBuildPlan();
  const q = useGameLive([], [], pos);
  const elapsed = useElapsed(q.dataUpdatedAt);
  const g = q.data;
  if (!g?.live) return null;
  return (
    <>
      <TimersHud g={g} max={6} elapsed={g.live.paused ? 0 : elapsed} />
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
  const elapsed = useElapsed(q.dataUpdatedAt);
  const g = q.data;
  if (!g?.live) return null;
  return (
    <>
      <SkillAnnounce s={g.skill} order={skillOrder} ab={ab} />
      <div className="hud-line">
        <WinBar req={req} />
        <NightHud g={g} me={hero} enemies={req.enemies} elapsed={g.live.paused ? 0 : elapsed} />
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

interface AlertPill {
  id: string;
  label: string;
  time: string;
  color: string;
  urgent?: boolean;
}

/** Floating alert strip right above Dota's skill bar: pops up 15-20s before wisdom rune, lotuses,
 * power/bounty runes, tormentor, neutral tier, night, or camp stack window (:45-:53). */
function AlertsWidget({ edit }: { edit: boolean }) {
  const { pos } = useBuildPlan();
  const q = useGameLive([], [], pos);
  const elapsed = useElapsed(q.dataUpdatedAt);
  const sounds = useUi((s) => s.sounds);
  const alertPrefs = useUi((s) => s.overlay.alerts);
  const chimed = useRef<Set<string>>(new Set());
  const g = q.data;
  const allow = (k: AlertEventKey) => alertEventOn(alertPrefs, k);

  const alerts: AlertPill[] = [];
  if (g?.live && !g.live.paused) {
    const clock = (g.live.clock ?? 0) + elapsed;
    const colors: Record<string, string> = {
      wisdom: '#7ee08a',
      lotus: '#ff8fc8',
      power: '#c77dff',
      bounty: '#f2c14e',
      water: '#4fb3ff',
      night: '#9db4ff',
    };
    const windows: Record<string, number> = {
      wisdom: 22,
      lotus: 18,
      power: 16,
      bounty: 18,
      water: 15,
      night: 15,
    };
    for (const t of g.timers ?? []) {
      if (!allow(t.key as AlertEventKey)) continue;
      const left = Math.max(0, Math.round(t.in - elapsed));
      const win = windows[t.key] ?? 15;
      if (left <= win && left > 0) {
        alerts.push({
          id: `${t.key}-${Math.floor((clock + left) / 30)}`,
          label: t.name,
          time: mmss(left),
          color: colors[t.key] ?? '#7aa8ff',
          urgent: left <= 8,
        });
      }
    }
    if (allow('neutral') && g.neutral_tier) {
      const nt = g.neutral_tier;
      if (nt.tier != null && nt.ago != null && nt.ago < 35) {
        alerts.push({ id: `nt-open-${nt.tier}`, label: `Тир ${nt.tier} нейтралок открыт`, time: 'бери', color: '#59d7c8', urgent: true });
      } else if (nt.next && nt.in != null && nt.in - elapsed <= 18 && nt.in - elapsed > 0) {
        alerts.push({ id: `nt-soon-${nt.next}`, label: `Тир ${nt.next} нейтралок`, time: mmss(nt.in - elapsed), color: '#59d7c8' });
      }
    }
    if (allow('tormentor')) {
      const torm = g.objectives?.tormentor;
      if (torm && torm.state === 'dead' && torm.in != null) {
        const left = Math.round(torm.in - elapsed);
        if (left > 0 && left <= 25) {
          alerts.push({ id: `torm-${Math.floor((clock + left) / 60)}`, label: 'Терзатель', time: mmss(left), color: '#ff8a8a', urgent: left <= 8 });
        }
      } else if (clock >= 14 * 60 + 35 && clock < 15 * 60) {
        const left = Math.round(15 * 60 - clock);
        alerts.push({ id: 'torm-first', label: 'Терзатель (15:00)', time: mmss(left), color: '#ff8a8a', urgent: left <= 8 });
      }
    }
    // Camp stacking reminder (:44..:54 each minute from 1:30 to 20:00)
    if (allow('stack') && clock >= 90 && clock <= 20 * 60) {
      const sec = Math.floor(clock) % 60;
      if (sec >= 44 && sec <= 54) {
        const left = 54 - sec;
        alerts.push({
          id: `stack-${Math.floor(clock / 60)}`,
          label: 'Стак кемпа',
          time: left > 0 ? `0:${String(left).padStart(2, '0')}` : 'тяни!',
          color: '#ffd166',
          urgent: sec >= 51,
        });
      }
    }
  }

  useEffect(() => {
    if (!sounds.on || !alerts.length) return;
    let ring = false;
    for (const a of alerts) {
      if (!chimed.current.has(a.id)) {
        chimed.current.add(a.id);
        ring = true;
      }
    }
    if (chimed.current.size > 60) chimed.current.clear();
    if (ring) play('done', sounds.volume * 0.65);
  }, [alerts.map((a) => a.id).join(','), sounds.on, sounds.volume]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!alerts.length) {
    return edit ? (
      <div className="wg-alerts">
        <span className="wg-alert" style={{ '--ac': '#7ee08a' } as React.CSSProperties}>
          <i />
          <b>Руна мудрости</b>
          <span>0:15</span>
        </span>
      </div>
    ) : null;
  }
  return (
    <div className="wg-alerts">
      {alerts.slice(0, 3).map((a) => (
        <span
          key={a.id}
          className={`wg-alert ${a.urgent ? 'is-urgent' : ''}`}
          style={{ '--ac': a.color } as React.CSSProperties}
        >
          <i />
          <b>{a.label}</b>
          <span>{a.time}</span>
        </span>
      ))}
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

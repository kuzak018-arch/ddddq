/**
 * Compact window over the game: one glass panel ~400px. On top a «Драфт / Билд / Линия» switch,
 * hero search (Ctrl+K), the draft in two rows of five portraits, the win bar, the lane line and the
 * top-5 picks; at the bottom the hotkey hint and whether the draft is read from the screen.
 * «Свернуть» turns it into a small pill: the best pick's portrait and the chances.
 * Build mode (auto once the match starts): items against the enemy draft. Lane mode: the lane.
 * Shares the draft with the main window through the backend session.
 */
import { useQuery } from '@tanstack/react-query';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import { useBans, useEvaluate, useHeroes, usePlan, useSettingsFromOtherWindow, useSuggest } from '../api/hooks';
import type { GamePlan, TopVs } from '../api/types';
import { Skills } from '../components/BuildView';
import { AiCoachCard } from '../components/AiCoachCard';
import { DefenseMatrixCard } from '../components/DefenseMatrixCard';
import { HeroSearch, type HeroSearchHandle } from '../components/HeroSearch';
import { EnemiesMode, MatchCountersCard, WinStrip } from './InGame';
import { LiveHints, togglePinnedItem, useBuildPlan, useDraftRequest, useMe } from './live';
import { WidgetsController, WidgetsMenu } from './Widgets';
import { Check } from '../components/glyphs';
import { IconClose } from '../components/Icons';
import { LaneView } from '../components/LaneView';
import { fmtPct, fmtSigned, HeroIcon, ItemIcon, plural } from '../components/ui';
import { overlayPicks } from '../lib/hud';
import { orderStatBuild } from '../lib/buildOrder';
import { onOverlayStatus, overlayStatus, setClickThrough, setOverlayEffect, showOverlay } from '../lib/overlay';
import { applyAccent } from '../lib/accent';
import { useResolvedTheme } from '../lib/theme';
import { useDraft } from '../state/draft';
import { startSync } from '../state/sync';
import { useUi } from '../state/ui';

/** Three tabs: the draft, the game (build, plan, lane in one column), the enemies. */
type Mode = 'draft' | 'game' | 'enemies';
const FULL = { w: 400, h: 660 };
const PILL = { w: 320, h: 64 };

export function OverlayApp() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clickThrough, setCT] = useState(false);
  const [effectInUse, setEffectInUse] = useState<'acrylic' | 'tint'>('tint');
  const [collapsed, setCollapsed] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null); // null: follow the setting (auto = build in a match)
  const ov = useUi((s) => s.overlay);
  const accent = useUi((s) => s.accent);
  const theme = useResolvedTheme(useUi((s) => s.theme));
  const phase = useDraft((s) => s.phase);
  const manualPerf = useUi((s) => s.performance);
  const perf = manualPerf || (ov.autoPerf && phase === 'game');
  const search = useRef<HeroSearchHandle>(null);
  useSettingsFromOtherWindow();
  const fullSize = useRef(FULL);

  useEffect(() => {
    document.documentElement.classList.add('is-overlay');
    document.documentElement.dataset.theme = theme;
    applyAccent(accent, theme === 'light');
  }, [theme, accent]);
  useEffect(() => {
    const stopSync = startSync(() => setReady(true), (e) => setError(e instanceof Error ? e.message : String(e)));
    overlayStatus().then((s) => setCT(s.click_through));
    const unlisten = onOverlayStatus((s) => setCT(s.click_through));
    return () => { stopSync(); unlisten(); };
  }, []);
  // Acrylic blurs the game behind the window; airy low-alpha tint keeps the Liquid Glass look
  useEffect(() => {
    const want = perf ? 'tint' : ov.effect;
    const t = setTimeout(() => void setOverlayEffect(want, 16 + ov.opacity * 44).then(setEffectInUse), 300);
    return () => clearTimeout(t);
  }, [ov.effect, ov.opacity, perf]);
  useEffect(() => {
    document.documentElement.classList.toggle('perf', perf);
  }, [perf]);
  // the window remembers its size: a pill size left from last time would squeeze the full panel
  useEffect(() => {
    if (!isTauri()) return;
    const w = getCurrentWindow();
    w.innerSize().then(async (s) => {
      const f = await w.scaleFactor();
      if (s.height / f < 300) await w.setSize(new LogicalSize(FULL.w, FULL.h));
    });
  }, []);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  useEffect(() => {
    let frame = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.code === 'KeyK') {
        e.preventDefault();
        const focus = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => search.current?.focus());
        };
        setMode('draft');
        if (collapsedRef.current) void toggleCollapsed(false).then(focus);
        else focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', onKey); };
  }, []);

  async function toggleCollapsed(on: boolean) {
    if (isTauri()) {
      const w = getCurrentWindow();
      if (on) {
        const s = await w.innerSize();
        const f = await w.scaleFactor();
        fullSize.current = { w: s.width / f, h: s.height / f };
        await w.setSize(new LogicalSize(PILL.w, PILL.h));
      } else {
        await w.setSize(new LogicalSize(fullSize.current.w, Math.max(fullSize.current.h, 420)));
      }
    }
    setCollapsed(on);
  }

  const auto: Mode = ov.mode === 'auto' ? (phase === 'game' ? 'game' : 'draft') : ov.mode === 'build' ? 'game' : 'draft';
  const shown = mode ?? auto;
  return (
    <MotionConfig reducedMotion={perf ? 'always' : 'user'}>
      <WidgetsController />
      {collapsed ? (
        <div
          className={`ov ov--${effectInUse} ov--pill ${clickThrough ? 'is-through' : ''}`}
          data-mode={shown}
          style={{ opacity: ov.opacity }}
        >
          {ready ? <Pill onOpen={() => toggleCollapsed(false)} /> : <span className="muted">Подключаюсь…</span>}
        </div>
      ) : (
        <div
          className={`ov ov--${effectInUse} ${clickThrough ? 'is-through' : ''}`}
          data-mode={shown}
          style={{ opacity: ov.opacity }}
        >
      <header className="ov__head" data-tauri-drag-region>
        <div className="ov-switch" role="tablist" aria-label="Режим оверлея" onKeyDown={(e) => {
          const tabs = Array.from(e.currentTarget.querySelectorAll('button'));
          const i = tabs.indexOf(e.target as HTMLButtonElement);
          const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
            : e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : null;
          if (next == null) return;
          e.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
        }}>
          {(['draft', 'game', 'enemies'] as Mode[]).map((m) => (
            <button key={m} role="tab" id={`ov-tab-${m}`} aria-selected={shown === m} aria-controls="ov-pane" tabIndex={shown === m ? 0 : -1} className={`ov-switch__btn ${shown === m ? 'is-on' : ''}`} onClick={() => setMode(m)}>
              {shown === m && <motion.span layoutId="ov-pill" className="ov-switch__pill" transition={{ type: 'spring', stiffness: 380, damping: 34 }} />}
              <span title={m === 'game' ? 'Билд, план на игру и линия' : undefined}>{m === 'draft' ? 'Драфт' : m === 'game' ? 'Игра' : 'Враги'}</span>
            </button>
          ))}
        </div>
        <button
          className={`ov-round ${clickThrough ? 'is-on' : ''}`}
          aria-pressed={clickThrough}
          aria-label="Пропускать клики в игру"
          title={clickThrough ? `Клики проходят в игру · ${ov.interact} — управлять` : `Пропускать клики в игру (${ov.interact})`}
          onClick={() => setClickThrough(!clickThrough)}
        >
          <CursorIcon />
        </button>
        <WidgetsMenu />
        <button className="ov-round" title="Свернуть в таблетку" onClick={() => toggleCollapsed(true)}>
          <span className="ov-round__min" />
        </button>
        <button className="ov-round" title={`Скрыть (${ov.toggle})`} onClick={() => showOverlay(false)}>
          <IconClose />
        </button>
      </header>
      {!ready ? (
        <div className="ov__body ov__center muted">{error ? `Бэкенд не отвечает: ${error}` : 'Подключаюсь к бэкенду…'}</div>
      ) : (
        <div className="ov__body">
          <DisplayWarning />
          {shown !== 'draft' && <WinStripHere />}
          <div key={shown} className="ov__pane" id="ov-pane" role="tabpanel" aria-labelledby={`ov-tab-${shown}`}>
            {shown === 'draft' ? (
              <DraftMode search={search} />
            ) : shown === 'game' ? (
              <GameMode />
            ) : (
              <EnemiesHere />
            )}
          </div>
        </div>
      )}
      <footer className="ov__foot">
        <span className="ov__key" title={`${ov.toggle} — скрыть / показать оверлей`}>{ov.toggle}</span>
        <input
          className="ov__opacity"
          type="range"
          min={0.35}
          max={1}
          step={0.05}
          value={ov.opacity}
          title={`Прозрачность ${Math.round(ov.opacity * 100)}%`}
          aria-label="Прозрачность"
          onChange={(e) => useUi.getState().set({ overlay: { ...ov, opacity: Number(e.target.value) } })}
        />
        <ReadStatus />
        <span className="ov__grip" onPointerDown={() => { if (isTauri()) void getCurrentWindow().startResizeDragging('SouthEast'); }} title="Размер" />
      </footer>
        </div>
      )}
    </MotionConfig>
  );
}

function CursorIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
      <path d="M5 3l14 7-6 2-2 6z" />
    </svg>
  );
}

/** Whether the draft comes from the screen: «драфт распознан с экрана», waiting, or off. */
function ReadStatus() {
  const phase = useDraft((s) => s.phase);
  const st = useQuery({
    queryKey: ['vision-status-ov'],
    queryFn: () => api<{ enabled: boolean; cautious: boolean; running: boolean; last_read: number | null; locked: number }>('/vision/status'),
    refetchInterval: phase === 'draft' ? 4000 : 20000,
  }).data;
  let text = 'экран выкл';
  let on = false;
  if (st?.enabled) {
    const fresh = st.last_read && Date.now() / 1000 - st.last_read < 15;
    if (phase === 'draft' && fresh) {
      text = 'экран';
      on = true;
    } else text = phase === 'draft' ? 'читаю…' : 'ждёт';
  }
  return (
    <span className={`ov-status ${on ? 'is-on' : ''}`} title={
        st?.enabled
          ? `${st.cautious ? 'Учится: вписывает героя только при уверенности, после трёх одинаковых кадров. ' : ''}Исправленных вручную слотов: ${st.locked}`
          : 'Включается в настройках («Чтение драфта с экрана»)'
      }>
      <i />
      {text}
    </span>
  );
}

function DisplayWarning() {
  const d = useQuery({
    queryKey: ['dota-display'],
    queryFn: () => api<{ found: boolean; fullscreen?: boolean }>('/dota/display'),
    refetchInterval: 60_000,
  });
  if (!d.data?.found || !d.data.fullscreen) return null;
  return (
    <div className="ov__warn">
      Дота в полноэкранном режиме — оверлей поверх неё не виден. В игре: Настройки → Видео → Режим отображения →
      «Окно без рамки».
    </div>
  );
}

/** My hero: GSI knows it; otherwise the ally I clicked, or the only ally. */
function WinStripHere() {
  const req = useDraftRequest();
  const me = useMe(req);
  const phase = useDraft((s) => s.phase);
  return <WinStrip req={req} me={me} inGame={phase === 'game'} />;
}

function EnemiesHere() {
  const req = useDraftRequest();
  return <EnemiesMode enemies={req.enemies} pos={req.pos ?? 1} />;
}

const EMPTY_POOL_MAP: Partial<Record<1 | 2 | 3 | 4 | 5, number[]>> = {};

function DraftMode({ search }: { search: React.RefObject<HeroSearchHandle | null> }) {
  const d = useDraft();
  const req = useDraftRequest();
  const ev = useEvaluate(req);
  const s = useSuggest(req);
  const bans = useBans(req);
  const heroes = useHeroes().data;
  const myPoolMap = useUi((st) => st.myPool) ?? EMPTY_POOL_MAP;
  const poolOnly = useUi((st) => !!st.poolOnly);
  const posKey = (req.pos ?? 1) as 1 | 2 | 3 | 4 | 5;
  const posPool = myPoolMap[posKey] ?? [];
  const taken = new Set([...req.allies, ...req.enemies, ...req.bans]);
  const shownPicks = overlayPicks(s.data, posPool, poolOnly, taken);
  const p = ev.data?.p_win ?? 0.5;
  const me = useMe(req);
  const name = (h: number | null) => (h ? (heroes?.byId.get(h)?.name ?? '') : '');
  return (
    <div className="ov__draft">
      <div className="ov-search">
        <HeroSearch
          ref={search}
          compact
          unavailable={taken}
          placeholder="Герой: ам, пудж, вр…"
          onPick={(h, m) => {
            // into the empty slot the user clicked, else by the modifier (Shift — enemy, Alt — ban)
            const f = d.focus;
            const list = f.team === 'ally' ? d.allies : f.team === 'enemy' ? d.enemies : null;
            if (!m.shift && !m.alt && list && list[f.index] === null) d.place(h.id);
            else d.placeIn(m.shift ? 'enemy' : m.alt ? 'ban' : 'ally', h.id);
          }}
        />
        <kbd aria-hidden>Ctrl K</kbd>
      </div>
      <div className="ov-board">
        <MiniTeam heroes={d.allies} team="ally" mine={me} />
        <MiniTeam heroes={d.enemies} team="enemy" />
        <div className="ov-winbar">
          <b className="c-good">{fmtPct(p)}</b>
          <span className="ov-winbar__track">
            <i className="is-us" style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, p))})` }} />
            <i className="ov-winbar__mid" aria-hidden />
          </span>
          <b className="c-bad">{fmtPct(1 - p)}</b>
        </div>
      </div>
      <div className="ov-picks__head">
        <span className="kicker">
          Лучшие пики
          {posPool.length > 0 && (
            <button
              type="button"
              className={`ov-pin ${poolOnly ? 'is-on' : ''}`}
              style={{ marginLeft: 6 }}
              aria-pressed={poolOnly}
              title="Фильтровать пики только по твоему пулу героев"
              onClick={() => useUi.getState().set({ poolOnly: !poolOnly })}
            >
              Мой пул
            </button>
          )}
        </span>
        <span className="ov-pos">
          {[1, 2, 3, 4, 5].map((v) => (
            <button key={v} aria-pressed={v === req.pos} className={v === req.pos ? 'is-on' : ''} onClick={() => d.setPos(v)} title={`Моя позиция ${v}`}>
              {v}
            </button>
          ))}
        </span>
      </div>
      {s.isError && !s.data ? (
        <button className="ov-chip" onClick={() => void s.refetch()}>Не удалось загрузить пики. Повторить</button>
      ) : !shownPicks.length && (
        <p className="ov__empty" role="status">{s.isPending || s.isFetching ? 'Подбираю героев…' : req.allies.length === 5
          ? 'Команда собрана' : poolOnly && posPool.length ? 'Нет доступных героев. Отключи «Мой пул», чтобы увидеть другие пики.' : 'Нет доступных пиков'}</p>
      )}
      <ul className="ov__list">
        {shownPicks.map((r, i) => {
          const why = r.terms.find((t) => t.kind === 'comfort') ?? r.terms.find((t) => t.kind !== 'hero') ?? r.terms[0];
          return (
            <li key={r.hero}>
              <button
                type="button"
                className={i === 0 ? 'is-best' : ''}
                onClick={() => d.placeIn('ally', r.hero)}
                title={`Взять: ${name(r.hero)} (${fmtSigned(r.delta * 100)})`}
              >
                <span className="ov__rank">{i + 1}</span>
                <HeroIcon id={r.hero} size="sm" />
                <span className="ov__who">
                  <b>{name(r.hero)}</b>
                  <small>{r.composition || shortWhy(why?.text ?? '', name(r.hero))}</small>
                </span>
                <span className="ov__p">{fmtPct(r.p_win)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {!!bans.data?.bans.length && (
        <div className="ov__bans">
          <span className="label">Банить</span>
          {bans.data.bans.slice(0, 4).map((b) => (
            <button key={b.hero} type="button" aria-label={`Забанить ${name(b.hero)}`} onClick={() => d.placeIn('ban', b.hero)} title={`${name(b.hero)}: ${b.reason || fmtPct(b.pick_rate, 0)}`}>
              <HeroIcon id={b.hero} size="sm" />
            </button>
          ))}
        </div>
      )}
      {(req.enemies.length > 0 || req.allies.length > 0) && (
        <AiCoachCard hero={me} pos={req.pos ?? 1} allies={req.allies} enemies={req.enemies} mode="draft" compact />
      )}
    </div>
  );
}

/** «Lone Druid хорош против Anti-Mage +4.0%» → «хорош против Anti-Mage». */
function shortWhy(text: string, name: string): string {
  let s = text.replace(/\s*[+−-]?\d+(?:[.,]\d+)?%$/, '');
  if (name) s = s.split(name).join('').replace(/\s+/g, ' ').trim();
  return s.replace(/^синергия \+ /, 'синергия с ').replace(/^сила в мете$/, 'силён в мете');
}

function MiniTeam({ heroes, team, mine }: { heroes: (number | null)[]; team: 'ally' | 'enemy'; mine?: number | null }) {
  const { clear, myHero, setMyPick, setFocus, focus } = useDraft();
  return (
    <div className={`ov__team ov__team--${team}`}>
      <span className="ov__team-label">{team === 'ally' ? 'Мы' : 'Враги'}</span>
      {heroes.map((h, i) => (
        <button
          type="button"
          key={i}
          data-focused={!h && focus.team === team && focus.index === i}
          aria-label={`${team === 'ally' ? 'Союзник' : 'Враг'} ${i + 1}${h ? ', Delete — убрать' : ', выбрать слот'}`}
          onKeyDown={(e) => {
            if (h && (e.key === 'Delete' || e.key === 'Backspace')) {
              e.preventDefault();
              clear({ team, index: i });
            }
          }}
          className={`ov__slot ${h ? 'is-filled' : ''} ${h && h === mine ? 'is-me' : ''}`}
          title={
            h
              ? team === 'ally' && !myHero
                ? 'Клик — это мой герой (для линии), правый клик — убрать'
                : 'Правый клик — убрать'
              : `Слот ${i + 1}: клик — вводить сюда`
          }
          onClick={() => (h ? team === 'ally' && !myHero && setMyPick(h) : setFocus({ team, index: i }))}
          onContextMenu={(e) => {
            e.preventDefault();
            clear({ team, index: i });
          }}
        >
          {h ? <HeroIcon id={h} size="sm" /> : null}
        </button>
      ))}
    </div>
  );
}

/** The collapsed overlay: the best pick's portrait, its chance, our win probability and a mini live bar. */
function Pill({ onOpen }: { onOpen: () => void }) {
  const req = useDraftRequest();
  const ev = useEvaluate(req);
  const s = useSuggest(req);
  const heroes = useHeroes().data;
  const poolOnly = useUi((st) => !!st.poolOnly);
  const posPool = useUi((st) => st.myPool?.[(req.pos ?? 1) as 1 | 2 | 3 | 4 | 5]);
  const best = overlayPicks(s.data, posPool ?? [], poolOnly, new Set([...req.allies, ...req.enemies, ...req.bans]))[0];
  const pWin = ev.data?.p_win ?? 0.5;
  return (
    <button className="ov-pill" onClick={onOpen} title="Развернуть оверлей" data-tauri-drag-region>
      {best ? <HeroIcon id={best.hero} size="sm" /> : <span className="ov-pill__dot" />}
      <span className="ov-pill__info">
        <span className="ov-pill__row">
          <b>{best ? `${heroes?.byId.get(best.hero)?.name ?? ''} ${fmtPct(best.p_win)}` : 'Dota Drafter'}</b>
          <small className={pWin >= 0.52 ? 'c-good' : pWin <= 0.48 ? 'c-bad' : ''}> · {fmtPct(pWin, 0)}</small>
        </span>
        <span className="ov-pill__bar" aria-hidden>
          <i style={{ transform: `scaleX(${Math.max(0.05, Math.min(1, pWin))})` }} />
        </span>
      </span>
    </button>
  );
}

/** «Игра»: самое нужное в матче — live-подсказка, единый билд + ситуативка, краткий план и линия по клику. */
function GameMode() {
  const [lane, setLane] = useState(false);
  const req = useDraftRequest();
  const hasDraft = req.allies.length > 0 || req.enemies.length > 0;
  return (
    <div className="ov__game">
      <BuildMode />
      {req.enemies.length > 0 && <MatchCountersCard enemies={req.enemies} pos={req.pos ?? 1} compact />}
      {hasDraft && <PlanMode />}
      {req.enemies.length > 0 && (
        <section className="ov-card ov-card--tight">
          <button className={`ov__more ${lane ? 'is-open' : ''}`} onClick={() => setLane((v) => !v)} aria-expanded={lane}>
            <i aria-hidden>▸</i> Линия против врагов
          </button>
          <AnimatePresence initial={false}>
            {lane && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                style={{ overflow: 'hidden' }}
              >
                <LaneMode />
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      )}
    </div>
  );
}

function LaneMode() {
  const req = useDraftRequest();
  const me = useMe(req);
  const s = useSuggest(req);
  const hero = me ?? s.data?.main[0]?.hero ?? null;
  if (!hero) return <p className="muted ov__center">Возьми своего героя — здесь появится линия.</p>;
  return (
    <div className="ov__lane-mode">
      <LaneView hero={hero} pos={req.pos ?? 1} enemies={req.enemies} />
    </div>
  );
}

/** The build of top players (Divine+, Immortal, pros) from games where the enemy team had a draft
 * like this one (backend topgames.vs_draft). */
function TopVsBuild({ vs, title }: { vs: TopVs; title: React.ReactNode }) {
  const games = vs.games ?? 0;
  const who = Object.entries(vs.sources ?? {}).map(([label, n]) => `${label} ${n}`).join(' · ');
  const items = orderStatBuild({ boots: vs.boots ?? null, core: vs.core ?? [] });
  return (
    <div className="ov__topvs">
      <span className="kicker">{title}</span>
      <p className="hint">
        {games} {plural(games, 'игра', 'игры', 'игр')}, {vs.wins ?? 0} {plural(vs.wins ?? 0, 'победа', 'победы', 'побед')}
        {vs.full ? ` · ${vs.full} с тем же драфтом` : ''} · {who}
      </p>
      <div className="ov__items">
        {items.map((it) => (
          <ItemIcon key={it.key} k={it.key} title={`${it.name} ~${Math.round(it.minute ?? 0)} мин · ${Math.round((it.share ?? 1) * 100)}% игр`} size={36} />
        ))}
      </div>
    </div>
  );
}

const EMPTY_PINS: { key: string; name: string }[] = [];

function BuildMode() {
  const { d, req, allies, hero, build, dotaGuide, syncDotaBuild, found, laneVs, shownVs, plan, skillOrder, at } = useBuildPlan();
  const [laneOpp, setLaneOpp] = useState<number | null>(null);
  const hints = useUi((s) => s.overlay.hints);
  const pinned = useUi((s) => s.overlay.pinnedItems) ?? EMPTY_PINS;
  const toggleDotaSync = () => {
    const ov = useUi.getState().overlay;
    useUi.getState().set({ overlay: { ...ov, syncDotaBuild: !syncDotaBuild } });
  };
  if (!hero) return <p className="muted ov__center">Выбери героя в драфте — здесь появятся билд, прокачка и ситуативные предметы.</p>;
  return (
    <div className="ov__build">
      {d.phase === 'game' && hints && (
        <LiveHints
          plan={plan}
          pos={build.data?.build.pos ?? req.pos ?? 1}
          order={skillOrder}
          ab={build.data?.build.abilities ?? {}}
          hero={hero}
          enemies={req.enemies}
        />
      )}
      {!d.myHero && allies.length > 1 && (
        <div className="ov__row ov__row--start">
          <span className="label">Мой герой</span>
          {allies.map((a) => (
            <span key={a} className={a === hero ? 'is-on' : ''} onClick={() => d.setMyPick(a)}>
              <HeroIcon id={a} size="sm" />
            </span>
          ))}
        </div>
      )}
      {dotaGuide && (
        <section className="ov-card">
          <div className="ov__next-head">
            <span className="ov-dota-badge" title={`Синхронизировано из Dota 2 (${dotaGuide.source === 'workshop' ? 'Мастерская' : 'Твой гайд'})`}>
              Из Доты · {dotaGuide.title}
            </span>
            <button className="ov-chip ov-chip--x" onClick={toggleDotaSync} title="Переключить на статистический билд топов">
              Stratz
            </button>
          </div>
          <div className="ov__items">
            {plan.map((it) => (
              <ItemIcon
                key={it.key}
                k={it.key}
                title={`${it.name}${at(it.key, it.minute) ? ` ~${Math.round(at(it.key, it.minute))} мин` : ''}`}
                size={34}
              />
            ))}
          </div>
          {skillOrder.length > 0 && build.data && (
            <>
              <span className="kicker">Прокачка (из гайда Доты)</span>
              <div className="ov__skills">
                <Skills
                  b={{ ...(build.data.build.builds[0] ?? build.data.build.approximate ?? { skills: [], talents: [] } as never), skills: skillOrder }}
                  ab={build.data.build.abilities ?? {}}
                  size={20}
                  legend={false}
                />
              </div>
            </>
          )}
        </section>
      )}
      {build.error && <p className="muted">{(build.error as Error).message}</p>}
      {build.data && (() => {
        const r = build.data.build;
        const b = r.builds[0] ?? r.approximate;
        return (
          <>
            {!dotaGuide && (
              <>
                {r.status === 'loading' && <p className="hint">Обновляю топ-матчи: {r.progress.have}/{r.target}…</p>}
                {found ? (
                  <TopVsBuild vs={found} title="Билд топов против этого драфта" />
                ) : laneVs ? (
                  <TopVsBuild
                    vs={laneVs}
                    title={
                      <>
                        Билд топов против линии{' '}
                        {laneVs.lane.map((h) => (
                          <HeroIcon key={h} id={h} size="xs" />
                        ))}
                      </>
                    }
                  />
                ) : null}
                {b && (
                  <section className="ov-card">
                    {!shownVs && (
                      <>
                        <div className="ov__next-head">
                          <span className="kicker">
                            {b.approximate ? 'Билд героя' : `${b.title} · ${b.games} игр · ${Math.round((b.wr ?? 0) * 100)}%`}
                          </span>
                          {!syncDotaBuild && (
                            <button className="ov-chip ov-chip--x" onClick={toggleDotaSync} title="Брать билд из выбранного гайда в Dota 2">
                              Из Доты
                            </button>
                          )}
                        </div>
                        <div className="ov__items">
                          {plan.map((it) => (
                            <ItemIcon key={it.key} k={it.key} title={`${it.name} ~${Math.round(at(it.key, it.minute))} мин`} size={34} />
                          ))}
                        </div>
                      </>
                    )}
                    {(b.skills.length > 0 || (b.skill_order?.length ?? 0) > 0) && (
                      <>
                        <span className="kicker">Прокачка</span>
                        <div className="ov__skills">
                          <Skills b={b} ab={r.abilities ?? {}} size={20} legend={false} />
                        </div>
                      </>
                    )}
                  </section>
                )}
              </>
            )}
            {build.data.vs.length > 0 && (
              <section className="ov-card">
                <span className="kicker">Ситуативка против врагов</span>
                <ul className="ov__vs">
                  {build.data.vs.slice(0, 4).map((v) => {
                    const isPinned = pinned.some((x) => x.key === v.item);
                    return (
                      <li key={v.item} className={v.rare_on_hero ? 'is-rare' : ''}>
                        <ItemIcon k={v.item} title={v.name} size={28} />
                        <span className="ov__vs-body">
                          <b>{v.name}</b> {v.reasons[0]?.text}
                        </span>
                        <button
                          type="button"
                          className={`ov-pin ${isPinned ? 'is-on' : ''}`}
                          title={isPinned ? 'Убрать из очереди виджета «Золото»' : 'Поставить следующей целью в виджет «Золото»'}
                          onClick={() => togglePinnedItem(v.item, v.name)}
                        >
                          {isPinned ? (
                            <>
                              <Check size={11} /> В плане
                            </>
                          ) : (
                            '+ В план'
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            <DefenseMatrixCard
              hero={hero}
              pos={build.data.build.pos ?? req.pos ?? 2}
              enemies={req.enemies}
              laneOpp={laneOpp}
              onPickLaneOpp={setLaneOpp}
              compact
            />
            <AiCoachCard
              hero={hero}
              pos={build.data.build.pos ?? req.pos ?? 1}
              allies={req.allies}
              enemies={req.enemies}
              laneOpp={laneOpp}
              mode="game"
              compact
            />
          </>
        );
      })()}
    </div>
  );
}

const KILL: Record<'kill' | 'team' | 'avoid', { text: string; cls: string }> = {
  kill: { text: 'можно убить', cls: 'c-good' },
  team: { text: 'с командой', cls: 'muted' },
  avoid: { text: 'не трогай один', cls: 'c-bad' },
};

/** «План»: пики силы по минутам, 2 ключевых тезиса и кого можно ловить. */
function PlanMode() {
  const d = useDraft();
  const req = useDraftRequest();
  const me = useMe(req);
  const plan = usePlan(req.allies, req.enemies, me, d.phase === 'game');
  const p = plan.data;
  if (!p) return null;
  if (!p.timing && !p.tips.length && !(me && p.kill.length)) return null;
  return (
    <section className="ov-card ov__plan">
      <span className="kicker">План на игру</span>
      {p.timing && <TimingBar t={p.timing} />}
      {p.tips.slice(0, 2).map((t, i) => (
        <p key={i} className={`ov__tip is-${t.kind}`}>
          {t.text}
        </p>
      ))}
      {me && p.kill.length > 0 && (
        <div className="ov__kill">
          <span className="kicker">
            Цели{p.minute != null ? ` · ${Math.floor(p.minute)} мин` : ''}
          </span>
          {p.kill.map((k) => (
            <div key={k.hero} className="ov__kill-row">
              <HeroIcon id={k.hero} size="sm" />
              <b className={KILL[k.verdict].cls}>{KILL[k.verdict].text}</b>
              <span className="muted small">{k.reasons.join(', ')}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Who is stronger in each part of the game: above the line — us. */
function TimingBar({ t }: { t: NonNullable<GamePlan['timing']> }) {
  const max = Math.max(0.03, ...t.diff.map(Math.abs));
  return (
    <div className="ov__timing">
      {t.diff.map((v, i) => (
        <div key={i} className={`ov__timing-col ${t.now === i ? 'is-now' : ''}`} title={`${t.buckets[i]}: ${v > 0 ? 'сильнее мы' : v < 0 ? 'сильнее враги' : 'ровно'}`}>
          <span className="ov__timing-bar">
            <i className={v >= 0 ? 'is-us' : 'is-them'} style={{ height: `${(Math.abs(v) / max) * 50}%` }} />
          </span>
          <span className="small muted">{t.buckets[i]}</span>
        </div>
      ))}
    </div>
  );
}

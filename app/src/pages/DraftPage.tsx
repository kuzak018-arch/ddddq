/**
 * The draft. Top: «Мы» and «Враги» at the sides (portrait and position on every row, bans and ban
 * advice at the bottom), the win chance ring with the main reasons between them. Below: the best
 * picks for my position and, at the right, the lane and the build against this draft.
 */
import { ArrowRight, Ban, Crosshair, Hammer, ShieldBan, Sparkles, Users } from '../components/glyphs';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useBans, useBuild, useEvaluate, useHeroes, useProfile, useSettings, useSuggest } from '../api/hooks';
import type { DraftRequest, Suggestion, Term } from '../api/types';
import { AiCoachCard } from '../components/AiCoachCard';
import { DefenseMatrixCard } from '../components/DefenseMatrixCard';
import { Glass, Panel } from '../components/Glass';
import { HeroSearch, type HeroSearchHandle } from '../components/HeroSearch';
import { RoleIcon } from '../components/DotaIcons';
import { IconReset, Ti } from '../components/Icons';
import { LaneCard, LaneView } from '../components/LaneView';
import { PickComparison } from '../components/PickComparison';
import { Sheet } from '../components/Sheet';
import { AnimatedPercent, ErrorBox, fmtPct, fmtSigned, HeroIcon, ItemIcon, Loading, TermLine } from '../components/ui';
import { useCalmMotion } from '../lib/useCalmMotion';
import { assignPositions } from '../lib/positions';
import { selectCandidate, validCandidates } from '../lib/pickComparison';
import { MAX_BANS, picked, useDraft, type Slot } from '../state/draft';
import { useUi } from '../state/ui';

const POS_LABEL = ['', 'Керри', 'Мид', 'Оффлейн', 'Роумер', 'Саппорт'];
const MAIN_REASONS = 4;

export function DraftPage() {
  const d = useDraft();
  const settings = useSettings().data;
  const search = useRef<HeroSearchHandle>(null);
  const pos = d.pos ?? settings?.pos ?? 1;
  const comfort = d.comfort ?? settings?.use_comfort ?? true;

  const req: DraftRequest = useMemo(
    () => ({ allies: picked(d.allies), enemies: picked(d.enemies), bans: d.bans, pos, side: d.side, use_comfort: comfort }),
    [d.allies, d.enemies, d.bans, pos, d.side, comfort],
  );
  const taken = useMemo(() => new Set([...req.allies, ...req.enemies, ...req.bans]), [req]);
  const suggest = useSuggest(req);
  const me = useMyHero(pos);
  const top = suggest.data?.main[0]?.hero ?? null;
  const topName = useHeroName(top);
  const forHero = me ?? top; // the lane and the build: my hero, or the best pick while I have none
  const when = !me && top ? `если возьмёшь ${topName}` : undefined;

  useDraftHotkeys(search);

  return (
    <div className="dr">
      <div className="dr__top">
        <TeamPanel team="ally" pos={pos} />
        <WinPanel req={req} search={search} taken={taken} />
        <TeamPanel team="enemy" pos={pos} req={req} />
      </div>
      <Balance allies={req.allies} />
      <div className="dr__bottom">
        <PicksPanel req={req} comfort={comfort} onComfort={d.setComfort} suggest={suggest} />
        <div className="dr__side">
          <LanePanel hero={forHero} pos={pos} enemies={req.enemies} when={when} />
          <VsPanel hero={forHero} pos={pos} enemies={req.enemies} when={when} />
          <DefenseMatrixCard hero={forHero} pos={pos} enemies={req.enemies} laneOpp={null} />
          <AiCoachCard hero={forHero} pos={pos} allies={req.allies} enemies={req.enemies} mode="draft" />
        </div>
      </div>
    </div>
  );
}

const BALANCE_ROLES: { tag: string; label: string; hint: string }[] = [
  { tag: 'control', label: 'Контроль', hint: 'Станы и хексы, чтобы ловить коров' },
  { tag: 'initiation', label: 'Инициация', hint: 'Кто начинает драку первым' },
  { tag: 'damage', label: 'Урон', hint: 'Достаточно урона для убийства в драке' },
  { tag: 'push', label: 'Пуш', hint: 'Давление на башни и Рошана' },
  { tag: 'frontline', label: 'Фронтлайн', hint: 'Кто принимает первый фокус' },
  { tag: 'save', label: 'Сейв', hint: 'Подхил, щиты и спасение союзников' },
];

function Balance({ allies }: { allies: number[] }) {
  const [open, setOpen] = useState(false);
  const heroes = useHeroes().data;
  const known = allies.every((h) => heroes?.byId.get(h)?.tags);
  const rows = BALANCE_ROLES.map((r) => ({
    ...r,
    holders: allies.filter((h) => heroes?.byId.get(h)?.tags?.includes(r.tag)),
  }));
  const coreCovered = rows.slice(0, 5).filter((r) => r.holders.length > 0).length;

  return (
    <Glass as="section" className={`draft-balance ${open ? 'is-open' : ''}`} refracting aria-label="Баланс драфта">
      <button
        type="button"
        className="draft-balance__toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setTimeout(() => window.dispatchEvent(new Event('glass-relayout')), 290);
        }}
        title={open ? 'Свернуть баланс драфта' : 'Раскрыть подробный баланс драфта'}
      >
        <span className="draft-balance__head">
          <b>Баланс драфта</b>
          <span className={`draft-balance__badge ${coreCovered >= 4 ? 'is-good' : coreCovered >= 2 ? 'is-mid' : ''}`}>
            {known ? `${coreCovered}/5` : '—'}
          </span>
        </span>
        <span className="draft-balance__chips" aria-hidden={open}>
          {rows.slice(0, 5).map((r) => {
            const count = r.holders.length;
            return (
              <span key={r.tag} className={`draft-balance__chip ${count ? 'is-ok' : 'is-miss'}`}>
                <i />
                <span>{r.label}</span>
                <b>{known ? count : '—'}</b>
              </span>
            );
          })}
        </span>
        <span className="draft-balance__chev" aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      <div className="draft-balance__drawer" aria-hidden={!open}>
        <div className="draft-balance__drawer-in">
          <div className="draft-balance__grid">
            {rows.map((r) => {
              const count = r.holders.length;
              return (
                <div key={r.tag} className={`draft-balance__card ${count ? 'is-ok' : 'is-miss'}`} title={r.hint}>
                  <div className="draft-balance__card-top">
                    <span>{r.label}</span>
                    <b>{known ? count : '—'}</b>
                  </div>
                  <div className="draft-balance__holders">
                    {r.holders.length > 0 ? (
                      r.holders.map((hid) => <HeroIcon key={hid} id={hid} size="xs" />)
                    ) : (
                      <small className="muted">{allies.length ? 'не хватает' : 'выбери героев'}</small>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Glass>
  );
}

function useHeroName(id: number | null) {
  return useHeroes().data?.byId.get(id ?? -1)?.name ?? '';
}

/** Positions of a team's five slots (my position goes to my hero, or to the next pick I make). */
function useTeamPositions(team: 'ally' | 'enemy', pos: number) {
  const heroes = useHeroes().data;
  const d = useDraft();
  const slots = team === 'ally' ? d.allies : d.enemies;
  const myHero = team === 'ally' ? (d.myHero ?? d.myPick) : null;
  return useMemo(
    () =>
      assignPositions(slots, (h) => heroes?.byId.get(h)?.positions, {
        mine: team === 'ally' ? pos : undefined,
        fixed: myHero && slots.includes(myHero) ? { hero: myHero, pos } : null,
      }),
    [slots, heroes, team, pos, myHero],
  );
}

/** My hero: the one GSI reported, the ally I marked, or the ally that plays my position. */
function useMyHero(pos: number): number | null {
  const d = useDraft();
  const positions = useTeamPositions('ally', pos);
  if (d.myHero && d.allies.includes(d.myHero)) return d.myHero;
  if (d.myPick && d.allies.includes(d.myPick)) return d.myPick;
  const i = positions.indexOf(pos);
  return i >= 0 ? (d.allies[i] ?? null) : null;
}

function TeamPanel({ team, pos, req }: { team: 'ally' | 'enemy'; pos: number; req?: DraftRequest }) {
  const d = useDraft();
  const openHero = useUi((s) => s.openHero);
  const heroes = useHeroes().data;
  const slots = team === 'ally' ? d.allies : d.enemies;
  const positions = useTeamPositions(team, pos);
  const me = useMyHero(pos);
  const side = team === 'ally' ? d.side : d.side === 'radiant' ? 'dire' : d.side === 'dire' ? 'radiant' : null;
  const cycleSide = () => d.setSide(d.side === null ? 'radiant' : d.side === 'radiant' ? 'dire' : null);
  return (
    <Panel className={`dr-team dr-team--${team}`} refracting>
      <div className="dr-team__head">
        <span className={`kicker ${team === 'ally' ? 'c-radiant' : 'c-dire'}`}>
          <Ti icon={team === 'ally' ? Users : Crosshair} />
          {team === 'ally' ? 'Мы' : 'Враги'}
        </span>
        <button
          className={`dr-side ${side ? `dr-side--${side}` : ''}`}
          onClick={cycleSide}
          title="Сторона: нажми, чтобы сменить (Radiant / Dire / не знаю)"
        >
          {side === 'radiant' ? 'Radiant' : side === 'dire' ? 'Dire' : 'сторона ?'}
        </button>
      </div>
      <div className="dr-team__rows">
        {slots.map((h, i) => {
          const focus = d.focus.team === team && d.focus.index === i;
          const p = positions[i] ?? 0;
          const mine = team === 'ally' && (h ? h === me : p === pos && !me);
          return (
            <button
              key={i}
              className={`dr-row ${focus ? 'is-focus' : ''} ${h ? 'is-filled' : ''} ${mine ? 'is-mine' : ''}`}
              aria-pressed={focus}
              onClick={() => d.setFocus({ team, index: i })}
              onDoubleClick={() => h && openHero(h)}
              onContextMenu={(e) => {
                e.preventDefault();
                d.clear({ team, index: i });
              }}
              title={
                h
                  ? 'Двойной клик — страница героя, правый клик — убрать'
                  : `Слот ${i + 1}: клавиша ${team === 'ally' ? i + 1 : `Shift+${i + 1}`}`
              }
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {h ? (
                  <motion.span
                    key={h}
                    className="dr-row__icon"
                    initial={{ scale: 0.8, opacity: 0, filter: 'blur(6px)' }}
                    animate={{ scale: 1, opacity: 1, filter: 'blur(0px)' }}
                    exit={{ scale: 0.85, opacity: 0, filter: 'blur(4px)' }}
                    transition={{ type: 'spring', stiffness: 330, damping: 26, mass: 0.9 }}
                  >
                    <HeroIcon id={h} size="md" />
                  </motion.span>
                ) : (
                  <span key="empty" className="dr-row__empty" aria-hidden>
                    0{i + 1}
                  </span>
                )}
              </AnimatePresence>
              <span className="dr-row__text">
                <b>{h ? (heroes?.byId.get(h)?.name ?? '…') : 'Пусто'}</b>
                <small title={POS_LABEL[p]} className="dr-row__pos">
                  {p > 0 && <RoleIcon pos={p} size={12} />}
                  pos {p}
                  {mine && ' · ты'}
                </small>
              </span>
              {team === 'ally' && h && h !== d.myHero && (
                <span
                  role="button"
                  className={`dr-row__me ${h === me ? 'is-on' : ''}`}
                  title={h === me ? 'Это мой герой' : 'Отметить как моего героя'}
                  onClick={(e) => {
                    e.stopPropagation();
                    d.setMyPick(h === d.myPick ? null : h);
                  }}
                >
                  я
                </span>
              )}
            </button>
          );
        })}
      </div>
      {team === 'ally' ? <BanRow /> : req && <BanAdvice req={req} />}
    </Panel>
  );
}

function BanRow() {
  const { bans, focus, setFocus, clear } = useDraft();
  const heroes = useHeroes().data;
  const isFocus = focus.team === 'ban';
  return (
    <div className={`dr-bans ${isFocus ? 'is-focus' : ''}`} onClick={() => setFocus({ team: 'ban', index: 0 })} title="Клавиша B — вводить баны">
      <span className="dr-bans__label">
        <Ti icon={Ban} />
        Баны <small className="muted">{bans.length}/{MAX_BANS}</small>
      </span>
      {bans.length === 0 && <span className="muted small">кликни и вводи героев</span>}
      {bans.map((h, i) => (
        <span
          key={h}
          className="ban-pill"
          title="Правый клик — убрать"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            clear({ team: 'ban', index: i });
          }}
        >
          <HeroIcon id={h} size="xs" />
          <s>{heroes?.byId.get(h)?.name}</s>
        </span>
      ))}
    </div>
  );
}

/** Whom to ban: the heroes most harmful to us right now, one click puts them into the bans. */
function BanAdvice({ req }: { req: DraftRequest }) {
  const bans = useBans(req);
  const { placeIn } = useDraft();
  const heroes = useHeroes().data;
  return (
    <div className="dr-bans dr-bans--advice">
      <span className="dr-bans__label">
        <Ti icon={ShieldBan} />
        Кого банить
      </span>
      {bans.isPending && <Loading inline>Считаю…</Loading>}
      {bans.data?.bans.slice(0, 4).map((b) => (
        <button
          key={b.hero}
          className="ban-pill ban-pill--advice"
          onClick={() => placeIn('ban', b.hero)}
          title={`пикают ${fmtPct(b.pick_rate, 0)}, вред ${fmtSigned((1 / (1 + Math.exp(-b.harm)) - 0.5) * 100)}%\n${b.terms.map((t) => t.text).join('\n')}`}
        >
          <HeroIcon id={b.hero} size="xs" />
          <span>{heroes?.byId.get(b.hero)?.name}{b.reason && <small className="ban-reason">{b.reason}</small>}</span>
        </button>
      ))}
    </div>
  );
}

function WinPanel({ req, search, taken }: { req: DraftRequest; search: React.RefObject<HeroSearchHandle | null>; taken: Set<number> }) {
  const d = useDraft();
  const ev = useEvaluate(req);
  const p = ev.data?.p_win ?? 0.5;
  const empty = !req.allies.length && !req.enemies.length;
  const [all, setAll] = useState(false);
  const terms = ev.data?.terms.filter((t) => Math.abs(t.pct) >= 0.15) ?? [];
  return (
    <Panel className="dr-win" refracting>
      <div className="dr-win__search">
        <HeroSearch
          ref={search}
          unavailable={taken}
          hint="/"
          placeholder="Найти героя"
          onPick={(h, m) => (m.shift ? d.placeIn('enemy', h.id) : m.alt ? d.placeIn('ban', h.id) : d.place(h.id))}
        />
        <button className="btn btn--icon" onClick={d.reset} title="Очистить драфт (Ctrl+Backspace)" aria-label="Очистить драфт">
          <IconReset />
        </button>
      </div>
      <Ring p={p} />
      {ev.error && <ErrorBox error={ev.error} />}
      {empty ? (
        <p className="muted small dr-win__empty">
          Добавь героев: Enter — в выбранный слот, Shift+Enter — врагам, Alt+Enter — в баны. Здесь появится разбор.
        </p>
      ) : (
        <ul className="dr-reasons">
          {terms.slice(0, all ? undefined : MAIN_REASONS).map((t, i) => (
            <TermLine key={i} t={t} />
          ))}
          {terms.length > MAIN_REASONS && (
            <li><button className="dr-reasons__more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? 'Свернуть' : `Все причины (${terms.length})`}
            </button></li>
          )}
        </ul>
      )}
    </Panel>
  );
}

/** The win chance as a precision dial: Radiant emerald is us, Dire crimson the enemy, verdict pill cleanly below. */
function Ring({ p }: { p: number }) {
  const calm = useCalmMotion();
  const r = 72;
  const c = 2 * Math.PI * r;
  const verdict = p >= 0.54 ? 'Преимущество' : p <= 0.46 ? 'Сложный драфт' : 'Равный драфт';
  const verdictCls = p >= 0.54 ? 'is-good' : p <= 0.46 ? 'is-bad' : '';
  return (
    <div className="ring-wrap" role="meter" aria-label="Шанс на победу" aria-valuenow={Math.round(p * 100)} aria-valuemin={0} aria-valuemax={100} title={`Шанс на победу ${fmtPct(p)}`}>
      <div className="ring">
        <svg viewBox="0 0 170 170" aria-hidden>
          <defs>
            <linearGradient id="ring-rad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#2ad685" />
              <stop offset="100%" stopColor="#6cf5b3" />
            </linearGradient>
            <linearGradient id="ring-dire" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#d9483b" />
              <stop offset="100%" stopColor="#ff8476" />
            </linearGradient>
          </defs>
          <circle className="ring__inner" cx="85" cy="85" r="58" />
          <circle className="ring__ticks" cx="85" cy="85" r="61" />
          <circle className="ring__bad" cx="85" cy="85" r={r} style={{ stroke: 'url(#ring-dire)' }} />
          <motion.circle
            className="ring__good"
            cx="85"
            cy="85"
            r={r}
            style={{ stroke: 'url(#ring-rad)' }}
            strokeDasharray={c}
            initial={false}
            animate={{ strokeDashoffset: c * (1 - p) }}
            transition={calm ? { duration: 0 } : { type: 'spring', stiffness: 120, damping: 22 }}
          />
        </svg>
        <div className="ring__text">
          {calm ? <div className="ring__num">{fmtPct(p, 0)}</div> : <AnimatedPercent value={p} className="ring__num" digits={0} />}
          <span>шанс на победу</span>
        </div>
      </div>
      <b className={`ring__verdict ${verdictCls}`}>{verdict}</b>
    </div>
  );
}

const EMPTY_POOL_MAP: Partial<Record<1 | 2 | 3 | 4 | 5, number[]>> = {};

function PicksPanel({ req, comfort, onComfort, suggest: s }: {
  req: DraftRequest;
  comfort: boolean;
  onComfort: (v: boolean) => void;
  suggest: ReturnType<typeof useSuggest>;
}) {
  const { placeIn } = useDraft();
  const heroes = useHeroes().data;
  const profile = useProfile().data;
  const full = req.allies.length >= 5;
  const [offrole, setOffrole] = useState(false);
  const [editPool, setEditPool] = useState(false);
  const [comparison, setComparison] = useState<number[]>([]);
  const selected = validCandidates(comparison, req);
  useEffect(() => {
    setComparison(ids => {
      const next = validCandidates(ids, req);
      return next.length === ids.length ? ids : next;
    });
  }, [req]);
  const compare = (id: number) => setComparison(ids => selectCandidate(validCandidates(ids, req), id));
  const take = (id: number) => {
    placeIn('ally', id);
    setComparison([]);
  };
  const actions = { onPick: take, onBan: (id: number) => placeIn('ban', id), selected, compare };
  const myPoolMap = useUi((st) => st.myPool) ?? EMPTY_POOL_MAP;
  const poolOnly = useUi((st) => !!st.poolOnly);
  const posKey = (req.pos ?? 1) as 1 | 2 | 3 | 4 | 5;
  const posPool = myPoolMap[posKey] ?? [];
  const poolSet = useMemo(() => new Set(posPool), [posPool]);

  const setPosPool = (nextIds: number[]) => {
    const ui = useUi.getState();
    ui.set({ myPool: { ...(ui.myPool ?? {}), [posKey]: nextIds } });
  };
  const addPoolHero = (hid: number) => {
    if (!poolSet.has(hid)) setPosPool([...posPool, hid]);
  };
  const removePoolHero = (hid: number) => {
    setPosPool(posPool.filter((x) => x !== hid));
  };
  const fillFromProfile = () => {
    const top = (profile?.heroes ?? []).slice(0, 8).map((h) => h.hero);
    if (top.length) setPosPool(Array.from(new Set([...posPool, ...top])));
  };

  const allSuggestions = useMemo(
    () => [...(s.data?.main ?? []), ...(s.data?.offrole ?? [])],
    [s.data],
  );
  const poolRows = useMemo(
    () =>
      allSuggestions
        .filter((r) => poolSet.has(r.hero))
        .sort((a, b) => b.p_win - a.p_win),
    [allSuggestions, poolSet],
  );
  const worstCountered = useMemo(() => {
    if (!req.enemies.length || !poolRows.length) return null;
    const bad = poolRows.filter((r) => r.p_win < 0.47).sort((a, b) => a.p_win - b.p_win)[0];
    const best = poolRows[0];
    if (!bad || !best || bad.hero === best.hero || best.p_win < bad.p_win + 0.04) return null;
    return { bad, best };
  }, [req.enemies.length, poolRows]);

  const shownRows = poolOnly && posPool.length > 0 ? poolRows : (s.data?.main ?? []);

  return (
    <Panel className="dr-picks" refracting>
      <div className="panel__head panel__head--wrap">
        <h2>
          <Ti icon={Sparkles} />
          Пики на {req.pos}-ю позицию {req.pos ? <RoleIcon pos={req.pos} size={18} className="h-role" /> : null}
        </h2>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="check" title="Показывать рекомендации только из твоего личного пула на эту роль">
            <input
              type="checkbox"
              checked={poolOnly && posPool.length > 0}
              disabled={posPool.length === 0}
              onChange={(e) => useUi.getState().set({ poolOnly: e.target.checked })}
            />
            только мой пул ({posPool.length})
          </label>
          <button
            type="button"
            className={`btn btn--sm ${editPool ? 'btn--accent' : 'btn--ghost'}`}
            onClick={() => setEditPool((v) => !v)}
          >
            {editPool ? 'Готово' : 'Мой пул'}
          </button>
          <label className="check" title="Твой опыт на героях сдвигает оценку (вес — в настройках)">
            <input type="checkbox" checked={comfort} onChange={(e) => onComfort(e.target.checked)} />
            учитывать опыт
          </label>
        </div>
      </div>

      {editPool && (
        <div className="pool-box glass glass--inset">
          <div className="pool-box__bar">
            <HeroSearch placeholder={`Добавить героя в пул pos ${posKey}…`} compact onPick={(h) => addPoolHero(h.id)} />
            {!!profile?.heroes.length && (
              <button type="button" className="btn btn--sm" onClick={fillFromProfile}>
                Из профиля (топ-8)
              </button>
            )}
          </div>
          {posPool.length === 0 ? (
            <p className="small muted">Пул на pos {posKey} пока пуст — добавь своих любимых героев через поиск выше.</p>
          ) : (
            <div className="pool-box__chips">
              {posPool.map((hid) => (
                <button
                  key={hid}
                  type="button"
                  className="pool-chip"
                  title="Убрать из пула"
                  onClick={() => removePoolHero(hid)}
                >
                  <HeroIcon id={hid} size="xs" />
                  <span>{heroes?.byId.get(hid)?.name ?? `#${hid}`}</span>
                  <i>×</i>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {worstCountered && (
        <div className="pool-warn small">
          <b>Осторожно с пулом:</b> {heroes?.byId.get(worstCountered.bad.hero)?.name} здесь слаб ({fmtPct(worstCountered.bad.p_win)}) — из твоего пула лучше{' '}
          <button type="button" className="link-btn" onClick={() => placeIn('ally', worstCountered.best.hero)}>
            {heroes?.byId.get(worstCountered.best.hero)?.name} ({fmtPct(worstCountered.best.p_win)})
          </button>
        </div>
      )}

      {!!selected.length && (
        <PickComparison req={req} selected={selected} onSelect={compare}
          onReset={() => setComparison([])} onPick={take} />
      )}
      {s.error && <ErrorBox error={s.error} />}
      {full ? (
        <p className="muted">Твоя команда собрана.</p>
      ) : s.isPending ? (
        <Loading>Подбираю героев…</Loading>
      ) : (
        <>
          {poolOnly && posPool.length > 0 && shownRows.length === 0 ? (
            <p className="muted small">Все герои твоего пула уже заняты или забанены — сними галочку «только мой пул».</p>
          ) : (
            <PickTable rows={shownRows} {...actions} />
          )}
          {!poolOnly && !!s.data?.offrole.length && (
            <>
              <button className="dr-reasons__more" onClick={() => setOffrole((v) => !v)}>
                {offrole ? 'Скрыть нестандартные' : `Нестандартные на эту позицию (${s.data.offrole.length})`}
              </button>
              {offrole && (
                <PickTable rows={s.data.offrole} {...actions} />
              )}
            </>
          )}
        </>
      )}
    </Panel>
  );
}

/** The suggestions as a stats table: chance with this pick and its gain, the hero's meta win rate,
 * how often it plays this position, its pick rate, and the two strongest reasons in this draft. */
function PickTable({ rows, onPick, onBan, selected, compare }: {
  rows: Suggestion[]; onPick: (hero: number) => void; onBan: (hero: number) => void;
  selected: number[]; compare: (hero: number) => void;
}) {
  const openHero = useUi((s) => s.openHero);
  const heroes = useHeroes().data;
  return (
    <table className="table picks">
      <thead>
        <tr>
          <th className="picks__n">#</th>
          <th>Герой</th>
          <th title="Шанс на победу, если взять этого героя, и насколько он выше, чем сейчас">Победа</th>
          <th title="Винрейт героя в мете на твоём ранге">Мета</th>
          <th title="Какая доля игр героя — на этой позиции">На поз.</th>
          <th title="Как часто героя берут">Пик</th>
          <th>Почему</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const name = heroes?.byId.get(r.hero)?.name ?? '';
          const plus = [...r.terms].filter((t) => t.pct > 0).sort((x, y) => y.pct - x.pct).slice(0, 2);
          return (
            <tr key={r.hero} className={`picks__row ${i === 0 ? 'is-top1' : ''}`} onClick={() => onPick(r.hero)} title="Клик по строке — взять в драфт">
              <td className="picks__n muted">
                <span className="picks__rank">{i + 1}</span>
              </td>
              <td>
                <span className="picks__hero">
                  <HeroIcon id={r.hero} size="sm" />
                  <b>{name}</b>
                  {r.specialist && (
                    <span className="pill warn" title="Высокий винрейт за счёт тех, кто на нём специализируется">
                      спец.
                    </span>
                  )}
                </span>
              </td>
              <td>
                <span className="picks__win-cell">
                  <b>{fmtPct(r.p_win)}</b>
                  <small className={r.delta >= 0 ? 'c-good' : 'c-bad'}>{fmtSigned(r.delta * 100)}</small>
                </span>
              </td>
              <td data-label="Мета" className={r.meta_wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.meta_wr)}</td>
              <td data-label="На позиции">{fmtPct(r.pos_share, 0)}</td>
              <td data-label="Пик" className="muted">{fmtPct(r.pick_rate, 0)}</td>
              <td className="picks__why">
                {r.composition && <span className="picks__reason" title={r.composition}>{r.composition}</span>}
                {plus.length ? plus.slice(0, r.composition ? 1 : 2).map((t, k) => (
                  <span key={k} className="picks__reason" title={t.text}>
                    {mainReason([t], name)} <small className="c-good">{fmtSigned(t.pct)}%</small>
                  </span>
                )) : !r.composition && <span className="muted">без явных плюсов в этом драфте</span>}
              </td>
              <td className="picks__acts" onClick={e => e.stopPropagation()}>
                <button type="button" className="btn btn--sm btn--ghost picks__compare"
                  aria-pressed={selected.includes(r.hero)}
                  disabled={selected.length === 2 && !selected.includes(r.hero)}
                  aria-label={`Сравнить — ${name}`}
                  title={selected.includes(r.hero) ? 'Убрать из сравнения' : 'Сравнить двух кандидатов'}
                  onClick={() => compare(r.hero)}>
                  {selected.includes(r.hero) ? 'Выбран' : 'Сравнить'}
                </button>
                <button
                  className="btn btn--sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPick(r.hero);
                  }}
                  aria-label={`Взять ${name}`}
                  title="Взять в нашу команду"
                >
                  Взять
                </button>
                <button
                  className="btn btn--sm btn--ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    onBan(r.hero);
                  }}
                  title="Забанить"
                  aria-label={`Забанить ${name}`}
                >
                  <Ti icon={Ban} />
                </button>
                <button
                  className="btn btn--sm btn--ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    openHero(r.hero);
                  }}
                  title="Страница героя"
                  aria-label={`Страница героя ${name}`}
                >
                  <Ti icon={ArrowRight} />
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** One short reason for a pick card: «Хорош против Anti-Mage», «Силён в мете», «Синергия с Lion». */
function mainReason(terms: Term[], name: string): string {
  const t = [...terms].sort((x, y) => y.pct - x.pct)[0];
  if (!t || t.pct <= 0) return t ? 'Без явных плюсов в этом драфте' : '';
  let s = t.text.replace(/\s*[+−-]\d+(?:[.,]\d+)?%$/, '');
  if (t.kind === 'hero') return 'Силён в мете';
  if (t.kind === 'synergy') {
    const pair = s.replace(/^синергия\s+/i, '').split(' + ');
    const other = pair.find((x) => x !== name);
    if (pair.length === 2 && other) return `Синергия с ${other}`;
  }
  if (name) s = s.split(name).join('');
  s = s.replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function LanePanel({ hero, pos, enemies, when }: { hero: number | null; pos: number; enemies: number[]; when?: string }) {
  const [open, setOpen] = useState(false);
  const name = useHeroName(hero);
  return (
    <Panel className="dr-lane" refracting>
      <LaneCard hero={hero} pos={pos} enemies={enemies} when={when} onMore={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)} title={`Линия: ${name}`}>
        <LaneView hero={hero} pos={pos} enemies={enemies} />
      </Sheet>
    </Panel>
  );
}

/** Items against this draft for my hero (or the best pick): the item and why. */
function VsPanel({ hero, pos, enemies, when }: { hero: number | null; pos: number; enemies: number[]; when?: string }) {
  const build = useBuild(hero, pos, enemies, true);
  const openBuild = useUi((s) => s.openBuild);
  const vs = build.data?.vs ?? [];
  return (
    <Panel className="dr-vs" refracting>
      <div className="lane-card__head">
        <span className="kicker">
          <Ti icon={Hammer} />
          Билд против драфта
        </span>
        {when && <span className="muted small">{when}</span>}
      </div>
      {!hero ? (
        <p className="muted small">Появится, когда будет твой герой или лучший пик.</p>
      ) : !enemies.length ? (
        <p className="muted small">Добавь врагов — подберу предметы против них.</p>
      ) : build.isPending ? (
        <Loading inline>Собираю…</Loading>
      ) : build.error ? (
        <ErrorBox error={build.error} />
      ) : (
        <ul className="vs-list">
          {vs.slice(0, 3).map((v) => (
            <li key={v.item}>
              <ItemIcon k={v.item} title={v.name} size={38} />
              <span>
                <b>{v.name}</b>
                <small className="muted">{v.reasons[0]?.text ?? ''}</small>
              </span>
            </li>
          ))}
          {!vs.length && <li className="muted small">Против этих врагов ничего особенного не нужно — обычный билд.</li>}
        </ul>
      )}
      {hero && (
        <button className="btn btn--sm" onClick={() => openBuild(hero)}>
          Весь билд
        </button>
      )}
    </Panel>
  );
}

function useDraftHotkeys(search: React.RefObject<HeroSearchHandle | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const d = useDraft.getState();
      const digit = /^Digit([1-5])$/.exec(e.code);
      if (e.key === '/') {
        e.preventDefault();
        search.current?.focus();
      } else if (digit && !e.ctrlKey && !e.altKey) {
        const slot: Slot = { team: e.shiftKey ? 'enemy' : 'ally', index: Number(digit[1]) - 1 };
        d.setFocus(slot);
        search.current?.focus();
        e.preventDefault();
      } else if (e.code === 'KeyB' && !e.ctrlKey) {
        d.setFocus({ team: 'ban', index: 0 });
        search.current?.focus();
        e.preventDefault();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && e.ctrlKey) {
        d.reset();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (d.focus.team === 'ban') d.clear({ team: 'ban', index: d.bans.length - 1 });
        else d.clear(d.focus);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [search]);
}

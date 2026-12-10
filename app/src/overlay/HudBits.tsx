/** The in-match pieces drawn as the game draws them: icons with a ring that fills up to the spawn,
 * colours for states, few words. Used by the widgets over the HUD and the overlay's «Сейчас». */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Clock,
  Coins,
  Crosshair,
  Droplet,
  Flower2,
  Gem,
  Hexagon,
  Moon,
  RotateCcw,
  Skull,
  Sun,
  
  
  Trophy,
  X,
  Zap,
  type LucideIcon,
} from '../components/glyphs';
import type { CSSProperties } from 'react';

import { api, asset } from '../api/client';
import type { DraftRequest } from '../api/types';
import { useEvaluate } from '../api/hooks';
import { NeutralTip, useNeutrals } from '../components/NeutralItems';
import { Tip } from '../components/Tip';
import { HeroIcon, ItemIcon, Mins } from '../components/ui';
import { mmss, useThreats, type NeutralTierNow, type Objectives } from './InGame';
import type { GameLive, Pace, PlanItem } from './live';

/** Dota's own HUD pictures (public/dota-icons/hud, from the game's panorama files). */
const HUD = (name: string) => `${import.meta.env.BASE_URL}dota-icons/hud/${name}.webp`;

// the runes and the lotus as the game's map timers draw them
const LOOK: Record<string, { icon: LucideIcon; color: string; label: string; item?: string; src?: string }> = {
  power: { icon: Zap, color: '#c77dff', label: 'Сила', src: HUD('power') },
  water: { icon: Droplet, color: '#4fb3ff', label: 'Вода' },
  bounty: { icon: Coins, color: '#f2c14e', label: 'Богатство', src: HUD('bounty') },
  wisdom: { icon: BookOpen, color: '#7ee08a', label: 'Мудрость', src: HUD('wisdom') },
  lotus: { icon: Flower2, color: '#ff8fc8', label: 'Лотос', src: HUD('lotus') },
};

/** A small picture from Dota's HUD in a line of text (gold, buyback). */
function HudImg({ name, size = 16 }: { name: string; size?: number }) {
  return <img className="hud-img" src={HUD(name)} alt="" width={size} height={size} draggable={false} />;
}

/** A round icon with a ring that closes as the moment comes; `left` seconds of `period`. */
export function Ring({ icon: Icon, item, src, color, left, period, label, size = 30, pulse }: {
  icon: LucideIcon;
  item?: string;   // a game item's picture instead of the vector icon
  src?: string;    // a picture of Dota's HUD (the rune, Roshan, the Tormentor…), before `item`
  color: string;
  left: number | null;
  period: number | null;
  label: string;
  size?: number;
  pulse?: boolean;
}) {
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const done = left != null && period ? Math.min(1, Math.max(0, 1 - left / period)) : 1;
  return (
    <span className={`hud-ring ${pulse ? 'is-soon' : ''}`} style={{ '--c': color, width: size, height: size } as CSSProperties} title={label}>
      <svg className="hud-ring__svg" width={size} height={size} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="hud-ring__track" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          className="hud-ring__fill"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - done)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      {src ? (
        <img className="hud-ring__img hud-ring__img--hud" src={src} alt="" style={{ width: size * 0.7, height: size * 0.7 }} draggable={false} />
      ) : item ? (
        <img className="hud-ring__img" src={asset(`/icons/items/${item}.png`)} alt="" style={{ width: size * 0.62, height: size * 0.62 }} draggable={false} />
      ) : (
        <Icon size={size * 0.46} className="hud-ring__icon" />
      )}
    </span>
  );
}

function Chip({ children, className = '', title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span className={`hud-chip ${className}`} title={title}>
      {children}
    </span>
  );
}

function WaterRuneSvg() {
  return (
    <svg className="dota-token__water" width="24" height="24" viewBox="0 0 24 24" aria-hidden>
      <defs>
        <linearGradient id="dd-water-g" x1="35%" y1="5%" x2="70%" y2="95%">
          <stop offset="0%" stopColor="#d8fbff" />
          <stop offset="42%" stopColor="#43d8ff" />
          <stop offset="100%" stopColor="#0f78d8" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.2 17.6 11.4 16.4 18.6 12 21.8 7.6 18.6 6.4 11.4Z"
        fill="url(#dd-water-g)"
        stroke="#07223a"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M12 3.6 15.1 11.4 12 19.6 10.6 11.6Z" fill="rgba(255,255,255,0.34)" />
    </svg>
  );
}

/** Crisp Dota-2 native HUD circular timer medallion (matches Dota's borderless map timer bar). */
function DotaToken({
  src,
  customIcon,
  color,
  left,
  period,
  label,
  timeText,
  badge,
  pulse,
}: {
  src?: string;
  customIcon?: React.ReactNode;
  color: string;
  left: number | null;
  period: number | null;
  label: string;
  timeText: string;
  badge?: string | number | null;
  pulse?: boolean;
}) {
  const size = 46;
  const r = 19.5;
  const c = 2 * Math.PI * r;
  const done = left != null && period ? Math.min(1, Math.max(0, 1 - left / period)) : 1;
  return (
    <span className={`dota-token ${pulse ? 'is-soon' : ''}`} style={{ '--c': color } as CSSProperties} title={label}>
      <span className="dota-token__disc">
        <svg className="dota-token__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
          <circle cx={size / 2} cy={size / 2} r={r} className="dota-token__track" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            className="dota-token__fill"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - done)}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
        {src ? (
          <img className="dota-token__img" src={src} alt="" draggable={false} />
        ) : (
          customIcon
        )}
        {badge != null && badge !== '' && <i className="dota-token__badge">{badge}</i>}
      </span>
      <b className="dota-token__time">{timeText}</b>
    </span>
  );
}

/** Borderless Dota-2 style timers widget: one clean horizontal row of circular medallions,
 * bold «MM:SS ДО ЗАКАТА / ДО РАССВЕТА» line right underneath, and sleek Roshan & Tormentor badges. */
export function DotaTimersHud({
  g,
  elapsed = 0,
  hero,
  pos,
}: {
  g: GameLive;
  elapsed?: number;
  hero: number | null;
  pos: number;
}) {
  const qc = useQueryClient();
  const mark = useMutation({
    mutationFn: (body: { kind: 'roshan' | 'tormentor'; undo?: boolean }) => api('/game/mark', { body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game-live'] }),
  });

  const byKey = new Map(g.timers.map((t) => [t.key, t]));
  const water = byKey.get('water');
  const power = byKey.get('power');
  const bounty = byKey.get('bounty');
  const wisdom = byKey.get('wisdom');
  const lotus = byKey.get('lotus');
  const night = byKey.get('night');

  // Keep a crisp 5-medallion Dota bar: Water (<=4:00) or Power (>4:00), Bounty, Wisdom, Lotus, Neutral tier
  const runePrimary = water ?? power;
  const runeItems = [runePrimary, bounty, wisdom, lotus].filter((x): x is NonNullable<typeof x> => !!x);

  const nt = g.neutral_tier;
  const ntFresh = nt != null && nt.tier != null && nt.ago != null && nt.ago < 120;
  const ntLeft = nt?.in != null ? Math.max(0, Math.round(nt.in - elapsed)) : null;
  const ntPeriods: Record<number, number> = { 1: 300, 2: 900, 3: 900, 4: 1200 };
  const ntTierNum = ntFresh ? nt?.tier : (nt?.next ?? nt?.tier ?? null);

  const nightLeft = night ? Math.max(0, Math.round(night.in - elapsed)) : null;
  const nightLabel = night ? (night.name === 'Ночь' ? 'ДО ЗАКАТА' : 'ДО РАССВЕТА') : null;

  const obj = g.objectives;
  const r = obj?.roshan;
  const t = obj?.tormentor;
  const objColor = (s: string) => (s === 'alive' ? '#5ad07a' : s === 'maybe' ? '#f2c14e' : '#ff6b6b');
  const rPeriod = r?.state === 'dead' ? 8 * 60 : r?.state === 'maybe' ? 3 * 60 : null;
  const rIn = r?.in != null ? Math.max(0, Math.round(r.in - elapsed)) : null;
  const tIn = t?.in != null ? Math.max(0, Math.round(t.in - elapsed)) : null;
  const rAegis = r?.aegis != null ? Math.max(0, Math.round(r.aegis - elapsed)) : null;
  const pit = r?.pit === 'top' ? 'верхнее логово' : r?.pit === 'bottom' ? 'нижнее логово' : '';
  const rTitle = r
    ? r.state === 'alive'
      ? `Рошан жив${pit ? ` · ${pit}` : ''}`
      : r.state === 'maybe'
        ? 'Рошан может быть жив'
        : 'Рошан мёртв'
    : '';
  const tSide = t?.side === 'radiant' ? 'Свет' : 'Тьма';
  void hero;
  void pos;

  return (
    <div className="dota-timers">
      <div className="dota-timers__row">
        {runeItems.map((it) => {
          const left = Math.max(0, Math.round(it.in - elapsed));
          const look = LOOK[it.key] ?? { icon: Clock, color: '#e6dcc5', label: it.name };
          return (
            <DotaToken
              key={it.key}
              src={look.src}
              customIcon={it.key === 'water' ? <WaterRuneSvg /> : undefined}
              color={look.color}
              left={left}
              period={it.period ?? null}
              label={`${it.name} через ${mmss(left)}`}
              timeText={mmss(left)}
              pulse={left <= 15}
            />
          );
        })}
        {nt && (nt.next != null || ntFresh) && (
          <DotaToken
            src={HUD('neutral_timer')}
            color="#59d7c8"
            left={ntFresh ? 0 : ntLeft}
            period={nt.next ? (ntPeriods[nt.next] ?? 900) : null}
            label={ntFresh ? `Открылся тир ${nt.tier}` : `Нейтралки тир ${nt.next} через ${mmss(ntLeft ?? 0)}`}
            timeText={ntFresh ? 'открыт' : ntLeft != null ? mmss(ntLeft) : '—'}
            badge={ntTierNum}
            pulse={ntFresh || (ntLeft != null && ntLeft <= 20)}
          />
        )}
      </div>

      {nightLeft != null && nightLabel && (
        <div className={`dota-dn ${nightLeft <= 15 ? 'is-soon' : ''}`} title={`Смена времени суток через ${mmss(nightLeft)}`}>
          <span className="dota-dn__time">{mmss(nightLeft)}</span>
          <span className="dota-dn__lbl">{nightLabel}</span>
        </div>
      )}

      {r && t && (
        <div className="dota-obj">
          <span className={`dota-obj__item is-${r.state}`} title={rTitle}>
            <Ring icon={Skull} src={HUD('roshan')} color={objColor(r.state)} left={rIn} period={rPeriod} label={rTitle} size={24} />
            <b>{r.state === 'alive' ? (r.pit === 'top' ? 'жив ▲' : r.pit === 'bottom' ? 'жив ▼' : 'жив') : rIn != null ? mmss(rIn) : '?'}</b>
            {rAegis != null && (
              <span className="dota-obj__aegis" title={`Аегис ещё ${mmss(rAegis)}`}>
                <HudImg name="aegis" size={13} />
                {mmss(rAegis)}
              </span>
            )}
            {r.source !== 'dota' &&
              (r.source === 'mark' ? (
                <button className="dota-obj__btn" title="Отменить отметку Рошана" onClick={() => mark.mutate({ kind: 'roshan', undo: true })}>
                  <X size={11} />
                </button>
              ) : (
                <button className="dota-obj__btn" title="Отметить: Рошана убили сейчас" onClick={() => mark.mutate({ kind: 'roshan' })}>
                  <Crosshair size={11} />
                </button>
              ))}
          </span>

          <span className={`dota-obj__item is-${t.state}`} title={`Терзатель ${t.state === 'alive' ? 'жив' : `через ${mmss(tIn ?? 0)}`} · сторона ${tSide}`}>
            <Ring
              icon={Hexagon}
              src={HUD(t.side === 'dire' ? 'tormentor_dire' : 'tormentor_radiant')}
              color={objColor(t.state)}
              left={tIn}
              period={t.state === 'dead' ? 10 * 60 : null}
              label="Терзатель"
              size={24}
            />
            <b>{t.state === 'alive' ? `жив · ${tSide}` : mmss(tIn ?? 0)}</b>
            {t.source === 'mark' ? (
              <button className="dota-obj__btn" title="Отменить отметку Терзателя" onClick={() => mark.mutate({ kind: 'tormentor', undo: true })}>
                <X size={11} />
              </button>
            ) : (
              t.state === 'alive' && (
                <button className="dota-obj__btn" title="Отметить: Терзателя убили сейчас" onClick={() => mark.mutate({ kind: 'tormentor' })}>
                  <Crosshair size={11} />
                </button>
              )
            )}
          </span>
        </div>
      )}
    </div>
  );
}

/** Runes, lotuses, day and night: an icon with a ring, the time under it. */
export function TimersHud({ g, elapsed = 0, max = 5 }: { g: GameLive; elapsed?: number; max?: number }) {
  return (
    <div className="hud-timers">
      {g.timers.slice(0, max).map((t) => {
        const left = Math.max(0, Math.round(t.in - elapsed));
        const night = t.key === 'night';
        const look: { icon: LucideIcon; color: string; label: string; item?: string; src?: string } = night
          ? { icon: t.name === 'Ночь' ? Moon : Sun, color: t.name === 'Ночь' ? '#9db4ff' : '#ffcf5a', label: t.name }
          : (LOOK[t.key] ?? { icon: Clock, color: '#bbb', label: t.name });
        return (
          <Chip key={t.key} className="hud-chip--col" title={`${t.name} через ${mmss(left)}`}>
            <Ring icon={look.icon} item={look.item} src={look.src} color={look.color} left={left} period={t.period ?? null} label={t.name} pulse={left <= 15} />
            <b className={left <= 15 ? 'is-soon' : ''}>{mmss(left)}</b>
            <small>{look.label}</small>
          </Chip>
        );
      })}
    </div>
  );
}

/** Roshan and the Tormentor: the state as a colour, the countdown, a cross-hair to mark the kill. */
export function ObjectivesHud({ o }: { o: Objectives }) {
  const qc = useQueryClient();
  const mark = useMutation({
    mutationFn: (body: { kind: 'roshan' | 'tormentor'; undo?: boolean }) => api('/game/mark', { body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game-live'] }),
  });
  const r = o.roshan;
  const t = o.tormentor;
  const color = (s: string) => (s === 'alive' ? '#5ad07a' : s === 'maybe' ? '#f2c14e' : '#ff6b6b');
  const rPeriod = r.state === 'dead' ? 8 * 60 : r.state === 'maybe' ? 3 * 60 : null;
  const pit = r.pit === 'top' ? 'верхнее логово' : r.pit === 'bottom' ? 'нижнее логово' : '';
  const rTitle = r.state === 'alive' ? `Рошан жив${pit ? ` · ${pit}` : ''}` : r.state === 'maybe' ? 'Рошан может быть жив' : 'Рошан мёртв';
  const side = t.side === 'radiant' ? 'Свет' : 'Тьма';
  return (
    <div className="hud-obj">
      <Chip className={`hud-chip--obj is-${r.state}`} title={rTitle}>
        <Ring icon={Skull} src={HUD('roshan')} color={color(r.state)} left={r.in ?? null} period={rPeriod} label={rTitle} />
        <span className="hud-obj__text">
          <b>{r.state === 'alive' ? (r.pit === 'top' ? 'жив ▲' : r.pit === 'bottom' ? 'жив ▼' : 'жив') : r.in != null ? mmss(r.in) : '?'}</b>
          <small>Рошан{r.state === 'maybe' ? ' · может' : ''}</small>
        </span>
        {r.aegis != null && (
          <span className="hud-aegis" title={`Аегис ещё ${mmss(r.aegis)}`}>
            <HudImg name="aegis" size={14} /> {mmss(r.aegis)}
          </span>
        )}
        {r.source !== 'dota' &&
          (r.source === 'mark' ? (
            <button className="hud-btn" title="Отменить отметку" onClick={() => mark.mutate({ kind: 'roshan', undo: true })}>
              <X size={12} />
            </button>
          ) : (
            <button className="hud-btn" title="Рошана убили сейчас" onClick={() => mark.mutate({ kind: 'roshan' })}>
              <Crosshair size={12} />
            </button>
          ))}
      </Chip>
      <Chip className={`hud-chip--obj is-${t.state}`} title={`Терзатель ${t.state === 'alive' ? 'жив' : `через ${mmss(t.in ?? 0)}`} · сторона ${side}`}>
        <Ring icon={Hexagon} src={HUD(t.side === 'dire' ? 'tormentor_dire' : 'tormentor_radiant')} color={color(t.state)} left={t.in} period={t.state === 'dead' ? 10 * 60 : null} label="Терзатель" />
        <span className="hud-obj__text">
          <b>{t.state === 'alive' ? `жив · ${side}` : mmss(t.in ?? 0)}</b>
          <small>Терзатель</small>
        </span>
        {t.source === 'mark' ? (
          <button className="hud-btn" title="Отменить отметку" onClick={() => mark.mutate({ kind: 'tormentor', undo: true })}>
            <X size={12} />
          </button>
        ) : (
          t.state === 'alive' && (
            <button className="hud-btn" title="Терзателя убили сейчас" onClick={() => mark.mutate({ kind: 'tormentor' })}>
              <Crosshair size={12} />
            </button>
          )
        )}
      </Chip>
    </div>
  );
}

/** The neutral tier: a gem with the tier, the countdown to the next one; a flash when one opens. */
export function NeutralHud({ t, hero, pos, held }: { t: NeutralTierNow; hero: number | null; pos: number; held: string | null }) {
  const d = useNeutrals(hero, pos).data;
  const fresh = t.tier != null && t.ago != null && t.ago < 120;
  const row = fresh ? d?.tiers.find((x) => x.tier === t.tier) : undefined;
  const pop = row?.items.filter((i) => i.popular) ?? [];
  const periods: Record<number, number> = { 1: 300, 2: 600, 3: 600, 4: 600, 5: 1500 };
  return (
    <div className={`hud-neutral ${fresh ? 'is-fresh' : ''}`}>
      <Chip className="hud-chip--col" title={fresh ? `Открылся тир ${t.tier}` : t.next ? `Тир ${t.next} через ${mmss(t.in ?? 0)}` : 'Открыты все тиры'}>
        <span className="hud-gem">
          <Ring icon={Gem} src={HUD('neutral_timer')} color="#59d7c8" left={fresh ? 0 : t.in} period={t.next ? periods[t.next] ?? 600 : null} label="Нейтралки" />
          <i>{fresh ? t.tier : (t.next ?? t.tier ?? '')}</i>
        </span>
        <b>{fresh ? 'открыт' : t.in != null ? mmss(t.in) : '—'}</b>
        <small>Тир {fresh ? t.tier : (t.next ?? t.tier ?? '')}</small>
      </Chip>
      {pop.map((it) => (
        <Tip key={it.key} content={<NeutralTip it={it} tierGames={row?.games} />}>
          <span className="hud-item" tabIndex={0}>
            <ItemIcon k={it.key} size={20} />
          </span>
        </Tip>
      ))}
      {held && (
        <span className="hud-item hud-item--held" title="В слоте нейтралки">
          <ItemIcon k={held} size={20} />
        </span>
      )}
    </div>
  );
}

/** The next item: its icon filling up with the gold, then coins missing, my pace, top players'. */
export function GoldHud({ g, plan }: { g: GameLive; plan: PlanItem[] }) {
  const qc = useQueryClient();
  const skip = useMutation({
    mutationFn: (key: string) => api('/game/skip', { body: { key } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game-live'] }),
  });
  const n = g.next;
  if (!g.live || !n) return null;
  const clock = g.live.clock ?? 0;
  const pct = Math.round((100 * (n.cost - n.left + Math.min(g.live.gold ?? 0, n.left))) / Math.max(1, n.cost));
  const planned = plan.find((p) => p.key === n.key);
  const top = planned?.minute ?? null;
  const eta = !n.ready && g.live.gpm ? clock + (n.missing / g.live.gpm) * 60 : null;
  const late = (eta ?? clock) / 60 > (top ?? Infinity) + 1;
  const replaced = (g.passed ?? []).filter((p) => p.why === 'replaced').slice(-1)[0];
  return (
    <div className={`hud-gold ${n.ready ? 'is-ready' : ''}`}>
      <span className="hud-fill" style={{ '--p': `${pct}%` } as CSSProperties} title={n.name}>
        <ItemIcon k={n.key} title={n.name} size={34} />
        <i>
          <ItemIcon k={n.key} size={34} />
        </i>
      </span>
      <div className="hud-gold__nums">
        <b className="hud-gold__name">{n.name}</b>
        <span className="hud-stat">
          <Chip className={n.ready ? 'c-good' : ''} title={n.ready ? 'Хватает — можно покупать' : `Не хватает ${n.missing.toLocaleString('ru')} золота`}>
            <HudImg name="gold_small" size={14} /> {n.ready ? 'хватает' : `−${n.missing.toLocaleString('ru')}`}
          </Chip>
          <small>золото</small>
        </span>
        {eta != null && (
          <span className="hud-stat">
            <Chip className={late ? 'c-bad' : ''} title="Когда купишь при своём темпе">
              <Mins m={eta / 60} />
            </Chip>
            <small>ты купишь</small>
          </span>
        )}
        {top != null && (
          <span className="hud-stat">
            <Chip className="muted" title={planned?.top ? 'У топов в выигранных играх' : 'Обычно на твоём ранге'}>
              <Trophy size={12} /> {Math.floor(top)}:{String(Math.round((top % 1) * 60)).padStart(2, '0')}
            </Chip>
            <small>{planned?.top ? 'у топов' : 'обычно'}</small>
          </span>
        )}
      </div>
      <button className="hud-btn hud-btn--corner" title="Не собираю — показать следующий предмет" onClick={() => skip.mutate(n.key)}>
        <X size={12} />
      </button>
      {replaced && (
        <span className="hud-note" title={`${replaced.name} пропущен — собран ${replaced.by_name ?? replaced.by}`}>
          <ItemIcon k={replaced.key} size={14} />→<ItemIcon k={replaced.by ?? ''} size={14} />
        </span>
      )}
    </div>
  );
}

export function BuybackHud({ g }: { g: GameLive }) {
  const b = g.buyback;
  if (!b) return null;
  const cls = b.cooldown ? 'muted' : b.enough ? 'c-good' : 'c-bad';
  return (
    <Chip className={cls} title={b.cooldown ? `Выкуп на перезарядке ${mmss(b.cooldown)}` : b.enough ? 'На выкуп хватает' : `На выкуп не хватает ${b.missing.toLocaleString('ru')}`}>
      <RotateCcw size={13} /> выкуп {b.cooldown ? mmss(b.cooldown) : b.cost.toLocaleString('ru')}
    </Chip>
  );
}

const fmtN = (n: number) => Math.round(n).toLocaleString('ru');
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtN(Math.abs(n))}`;

/** The «Нетворс» widget: mine now, the top players' at this minute, how far ahead or behind. */
export function NetworthHud({ nw }: { nw: NonNullable<Pace['networth']> }) {
  const pct = Math.round((nw.ratio - 1) * 100);
  const cls = nw.verdict === 'bad' ? 'c-bad' : nw.verdict === 'good' ? 'c-good' : '';
  return (
    <div
      className="hud-pace"
      title={`К ${nw.minute}-й минуте у топов на этом герое в среднем ${fmtN(nw.top)} (по ${nw.games} играм)${nw.estimated ? '; твой нетворс оценён по GPM' : ''}`}
    >
      <span className="hud-pace__now">
        <HudImg name="gold_small" size={16} />
        <b>{nw.estimated ? '≈ ' : ''}{fmtN(nw.now)}</b>
        <small>нетворс · {nw.minute} мин</small>
      </span>
      <span className="hud-pace__vs">
        <b className={cls}>
          {signed(nw.now - nw.top)} ({pct > 0 ? '+' : ''}
          {pct}%)
        </b>
        <small>к топам · у них {fmtN(nw.top)}</small>
      </span>
    </div>
  );
}

/** The «Крипы» widget: last hits now, what is usual on the hero at this minute, the gap. */
export function CreepsHud({ lh }: { lh: NonNullable<Pace['last_hits']> }) {
  const gap = lh.expected != null ? lh.last_hits - lh.expected : null;
  const cls = lh.few ? 'c-bad' : gap != null && gap > 0 ? 'c-good' : '';
  return (
    <div
      className="hud-pace"
      title={`${lh.per_min.toLocaleString('ru')} добиваний в минуту${lh.percentile != null ? ` — лучше, чем у ${lh.percentile}% игроков на этом герое` : ''} (OpenDota)`}
    >
      <span className="hud-pace__now">
        <Skull size={15} />
        <b>{lh.last_hits}</b>
        <small>крипов · {lh.minute} мин</small>
      </span>
      {gap != null && (
        <span className="hud-pace__vs">
          <b className={cls}>{signed(gap)}</b>
          <small>к обычному · обычно {lh.expected}</small>
        </span>
      )}
    </div>
  );
}

/** Night: a moon, the time, the portraits of the heroes stronger at night. */
export function NightHud({ g, me, enemies, elapsed = 0 }: { g: GameLive; me: number | null; enemies: number[]; elapsed?: number }) {
  const th = useThreats([...(me ? [me] : []), ...enemies]).data;
  const who = (th?.heroes ?? []).filter((h) => h.night);
  if (!who.length) return null;
  const t = g.timers.find((x) => x.key === 'night');
  const isNight = g.live?.daytime === false;
  const left = t ? Math.max(0, Math.round(t.in - elapsed)) : null;
  return (
    <span className={`hud-night ${isNight ? 'is-night' : ''}`} title={isNight ? 'Сейчас ночь — эти герои сильнее' : 'Ночью эти герои сильнее'}>
      <Moon size={14} />
      <small>{isNight ? 'ночь, сильнее:' : 'ночью сильнее:'}</small>
      {!isNight && left != null && t?.name === 'Ночь' && <b>{mmss(left)}</b>}
      {who.map((h) => (
        <span key={h.hero} className={h.hero === me ? 'is-me' : 'is-enemy'}>
          <HeroIcon id={h.hero} size="xs" />
        </span>
      ))}
    </span>
  );
}

/** The draft's chances as a thin two-colour bar. */
export function WinBar({ req }: { req: DraftRequest }) {
  const full = req.allies.length > 0 && req.enemies.length > 0;
  const ev = useEvaluate(req).data;
  if (!full || !ev) return null;
  const p = Math.round(ev.p_win * 100);
  return (
    <span className="hud-win" title={`Шанс победы по драфту ${p}%`}>
      <small>драфт</small>
      <span className="hud-win__bar">
        <i style={{ width: `${p}%` }} />
      </span>
      <b className={p >= 50 ? 'c-good' : 'c-bad'}>{p}%</b>
    </span>
  );
}

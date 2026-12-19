import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, AppWindow, Check, Database, Download, KeyRound, Lightbulb, Monitor, Palette, Plug, ScanEye, Search, Sparkles, Upload, Volume2, Wand, type LucideIcon } from '../components/glyphs';

import { comboFromEvent, dotaKeyName, toggleOverlay, useHotkeyStatus } from '../lib/overlay';

import { api, subscribe } from '../api/client';
import { useHealth, useHeroes, useSaveSettings, useSettings } from '../api/hooks';
import type { Job, Settings } from '../api/types';
import { BrandMark, heroArt, PRESETS } from '../components/Chrome';
import { ExternalLink } from '../components/ExternalLink';
import { Glass, Panel } from '../components/Glass';
import { Ti } from '../components/Icons';
import { Section } from '../components/Section';
import { HeroSearch } from '../components/HeroSearch';
import { LaneBulkCard } from '../components/LaneBulkCard';
import { openWizard } from '../components/Onboarding';
import { VersionCard } from '../components/VersionCard';
import { useEffectsBlocked } from '../components/Effects';
import { ErrorBox, Segmented, Slider, Toggle } from '../components/ui';
import { LOGO_KEY, useIconResult, useLogoUrl } from '../lib/appIcon';
import { APP_ACCENTS, computeAccentTokens, DEFAULT_ACCENT, normalizeHex } from '../lib/accent';
import { MATERIALS, type Material } from '../lib/glassBackdrop';
import { PAGE_ANIMS, replayPageIn } from '../lib/pageAnim';
import { play } from '../lib/sounds';
import { autostartEnabled, setAutostart } from '../lib/tray';
import { loadBackgroundFile, saveBackgroundFile, saveFile } from '../state/bgstore';
import { resetWidgetPlaces, WIDGET_KINDS, WIDGET_NAMES, WIDGET_PRESETS, widgetOn } from '../lib/widgets';
import { ALERT_EVENT_LABELS, alertEventOn, useUi, type AppLayout, type Effect, type SettingsSection, type Theme } from '../state/ui';

/**
 * Settings: the appearance on the left, everything else in one scrolling column on the right.
 *
 * The right column is deliberately plain (it would not scroll with the wheel in the installed app):
 * one glass frame with one ordinary overflow-y:auto block inside it, the way every tab whose
 * scrolling works is built. Inside it there are only flat sections — no glass, no backdrop-filter,
 * no animations or transforms, no masks, no nested scrolling areas, no drag region, no wheel
 * handlers; the background effects are drawn under the window on this page, not over it.
 */
interface Card {
  id: string;
  section: SettingsSection;
  /** what the settings search finds it by */
  words: string;
  el: () => React.JSX.Element | null;
}

const CARDS: Card[] = [
  { id: 'account', section: 'account', words: 'аккаунт steam id friend stratz токен ключ steam api руководства', el: AccountCard },
  { id: 'data', section: 'account', words: 'данные модель обучение матчи обновить база патч скачать', el: DataCard },
  { id: 'lanes', section: 'account', words: 'данные линий графики пул линия', el: LaneBulkCard },
  { id: 'advice', section: 'draft', words: 'подсказки советы драфт позиция пул опыт ранг вес', el: AdviceCard },
  { id: 'ai', section: 'draft', words: 'ии ai коуч нейросеть groq gemini openrouter openai ключ бесплатный', el: AiCoachSettingsCard },
  { id: 'gsi', section: 'draft', words: 'gsi дота конфиг подключение игра драфт сам', el: GsiCard },
  { id: 'vision', section: 'draft', words: 'экран распознавание захват драфт по экрану картинка', el: VisionCard },
  { id: 'overlay', section: 'overlay', words: 'оверлей виджеты горячие клавиши прозрачность подсказки в игре таймеры', el: OverlayCard },
  { id: 'app', section: 'app', words: 'программа трей автозапуск звуки громкость мастер', el: AppCard },
  { id: 'version', section: 'app', words: 'версия обновления установить автоматически', el: VersionCard },
];
const LOOK_WORDS = 'оформление внешний вид тема светлая тёмная акцент цвет палитра фон обои материал стекло анимации логотип иконка эффекты макет вид панель слева справа сверху док пресеты стили готовые';

const STYLE_PRESETS: {
  id: string;
  name: string;
  sub: string;
  swatch: string;
  light?: boolean;
  apply: {
    theme: Theme;
    material: Material;
    background: { kind: 'preset'; id: string };
    bgBlur: number;
    bgDim: number;
    fx: { kind: Effect; intensity: number };
  };
}[] = [
  {
    id: 'liquid',
    name: 'Жидкое стекло',
    sub: 'Стекло · Ночь',
    swatch: 'radial-gradient(60% 70% at 20% 20%, #3641b8 0%, transparent 65%), radial-gradient(70% 70% at 85% 80%, #6d2899 0%, transparent 65%), #0a0b16',
    apply: { theme: 'dark', material: 'glass', background: { kind: 'preset', id: 'night' }, bgBlur: 0, bgDim: 0.15, fx: { kind: 'none', intensity: 0.5 } },
  },
  {
    id: 'acrylic',
    name: 'Акрил Графит',
    sub: 'Акрил · Графит',
    swatch: 'radial-gradient(70% 70% at 25% 20%, #4b505d 0%, transparent 60%), radial-gradient(60% 60% at 80% 90%, #242830 0%, transparent 70%), #121316',
    apply: { theme: 'dark', material: 'acrylic', background: { kind: 'preset', id: 'graphite' }, bgBlur: 0, bgDim: 0.12, fx: { kind: 'none', intensity: 0.5 } },
  },
  {
    id: 'neon',
    name: 'Ночной неон',
    sub: 'Стекло · Частицы',
    swatch: 'radial-gradient(55% 65% at 25% 25%, #2dd4bf 0%, transparent 60%), radial-gradient(65% 65% at 80% 75%, #8b5cf6 0%, transparent 65%), #090b16',
    apply: { theme: 'dark', material: 'glass', background: { kind: 'preset', id: 'night' }, bgBlur: 0, bgDim: 0.08, fx: { kind: 'particles', intensity: 0.45 } },
  },
  {
    id: 'frost',
    name: 'Фростивус',
    sub: 'Матовое · Снег',
    swatch: 'radial-gradient(65% 60% at 30% 15%, rgba(160, 210, 255, 0.35) 0%, transparent 65%), linear-gradient(180deg, #16202e 0%, #0b1018 100%)',
    apply: { theme: 'dark', material: 'matte', background: { kind: 'preset', id: 'slate' }, bgBlur: 0, bgDim: 0.1, fx: { kind: 'snow', intensity: 0.55 } },
  },
  {
    id: 'daylight',
    name: 'Светлое стекло',
    sub: 'Светлая · Стекло',
    swatch: 'radial-gradient(60% 55% at 15% 10%, #ffffff 0%, transparent 70%), linear-gradient(155deg, #f5f6fa 0%, #dce1ec 100%)',
    light: true,
    apply: { theme: 'light', material: 'glass', background: { kind: 'preset', id: 'light' }, bgBlur: 0, bgDim: 0, fx: { kind: 'none', intensity: 0.5 } },
  },
];

const LAYOUTS: { id: AppLayout; name: string; hint: string }[] = [
  { id: 'top', name: 'Сверху', hint: 'Классическая шапка' },
  { id: 'left', name: 'Слева', hint: 'Боковая панель' },
  { id: 'compact', name: 'Док слева', hint: 'Только иконки' },
  { id: 'floating', name: 'Плавающая', hint: 'Док внизу' },
  { id: 'right', name: 'Справа', hint: 'Панель справа' },
];

const SECTIONS: { id: SettingsSection; label: string; icon: LucideIcon; hint: string }[] = [
  { id: 'account', label: 'Аккаунт и данные', icon: KeyRound, hint: 'Steam ID, Stratz, ключ Steam, данные и модель' },
  { id: 'draft', label: 'Драфт и советы', icon: Lightbulb, hint: 'Советы, GSI, драфт по экрану' },
  { id: 'overlay', label: 'Оверлей и виджеты', icon: Monitor, hint: 'Оверлей, клавиши, виджеты в игре' },
  { id: 'look', label: 'Внешний вид', icon: Palette, hint: 'Тема, фон, материал, анимации' },
  { id: 'app', label: 'Программа', icon: AppWindow, hint: 'Трей, автозапуск, звуки, версия' },
];
const KNOWN = new Set<string>(SECTIONS.map((x) => x.id));

/**
 * Settings: the sections on the left (and a search over all of them), the open section on the right.
 *
 * The right column is deliberately plain (it would not scroll with the wheel in the installed app):
 * one glass frame with one ordinary overflow-y:auto block inside it, the way every tab whose
 * scrolling works is built. Inside it there are only flat sections — no glass, no backdrop-filter,
 * no animations or transforms, no masks, no nested scrolling areas, no drag region, no wheel
 * handlers; the background effects are drawn under the window on this page, not over it.
 * «Внешний вид» is its own glass panel (it has the animated controls) and is never inside it.
 */
export function SettingsPage() {
  const saved = useUi((s) => s.settingsTab);
  const set = useUi((s) => s.set);
  const section: SettingsSection = KNOWN.has(saved) ? saved : 'account'; // older versions kept 'main' / 'more'
  const [q, setQ] = useState('');
  const t = q.trim().toLowerCase().replace(/ё/g, 'е');
  const hit = (words: string) => words.replace(/ё/g, 'е').includes(t);
  const found = t ? CARDS.filter((c) => hit(c.words)) : null;
  const lookFound = !!t && hit(LOOK_WORDS);
  const open = (id: SettingsSection) => {
    setQ('');
    set({ settingsTab: id });
  };
  const shown = found ?? CARDS.filter((c) => c.section === section);
  const look = !found && section === 'look';
  return (
    <div className="settings settings--nav">
      <Glass as="nav" className="settings-nav" refracting aria-label="Разделы настроек">
        <div className="settings-nav__search glass glass--inset">
          <Ti icon={Search} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти настройку…" spellCheck={false} />
        </div>
        {SECTIONS.map((x) => (
          <button
            key={x.id}
            className={`settings-nav__item ${!found && x.id === section ? 'is-on' : ''}`}
            onClick={() => open(x.id)}
            title={x.hint}
          >
            <Ti icon={x.icon} />
            <span>
              <b>{x.label}</b>
              <small>{x.hint}</small>
            </span>
          </button>
        ))}
      </Glass>
      {look ? (
        <AppearanceCard />
      ) : (
        <div className="settings-side glass">
          <div className="settings-scroll">
            {found && !found.length && !lookFound && <p className="settings-none muted">Ничего не нашлось. Попробуй другое слово: «токен», «виджеты», «фон».</p>}
            {lookFound && (
              <section className="settings-section">
                <button className="btn" onClick={() => open('look')}>
                  <Ti icon={Palette} />
                  Внешний вид: тема, фон, материал, анимации <ArrowRight size={14} />
                </button>
              </section>
            )}
            {shown.map((c) => (
              <c.el key={c.id} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AppearanceCard() {
  const ui = useUi();
  const file = useRef<HTMLInputElement>(null);
  const heroes = useHeroes().data;
  const bg = ui.background;
  const fxBlocked = useEffectsBlocked();
  const [fileErr, setFileErr] = useState<string | null>(null);
  const reducedMotion = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  return (
    <Panel refracting>
      <h2>
        <Ti icon={Palette} />
        Внешний вид
      </h2>
      <div className="field">
        <span className="label">Готовые стили (в 1 клик)</span>
        <div className="style-presets">
          {STYLE_PRESETS.map((p) => {
            const active =
              ui.theme === p.apply.theme &&
              ui.material === p.apply.material &&
              bg.kind === 'preset' &&
              bg.id === p.apply.background.id &&
              ui.fx.kind === p.apply.fx.kind;
            return (
              <button
                key={p.id}
                type="button"
                className={`style-preset ${active ? 'is-on' : ''} ${p.light ? 'is-light' : ''}`}
                onClick={() => {
                  ui.set(p.apply);
                  if (ui.sounds.on) play('pick', ui.sounds.volume * 0.6);
                }}
              >
                <span className="style-preset__swatch" style={{ background: p.swatch }} aria-hidden>
                  <i className="style-preset__card" />
                </span>
                <span className="style-preset__meta">
                  <b>{p.name}</b>
                  <small>{p.sub}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="field">
        <span className="label">Тема</span>
        <Segmented
          value={ui.theme}
          onChange={(theme) => ui.set({ theme })}
          options={[
            { value: 'system', label: 'Как в системе' },
            { value: 'dark', label: 'Тёмная' },
            { value: 'light', label: 'Светлая' },
          ]}
        />
      </div>
      <div className="field">
        <span className="label">Акцентный цвет программы</span>
        <div className="accent-picker" role="radiogroup" aria-label="Акцентный цвет программы">
          {APP_ACCENTS.map((a) => {
            const cur = normalizeHex(ui.accent ?? DEFAULT_ACCENT);
            const active = cur === a.hex.toLowerCase();
            const ink = computeAccentTokens(a.hex, false).ink;
            return (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`accent-dot ${active ? 'is-on' : ''}`}
                style={{ '--sw': a.hex, '--sw-ink': ink } as CSSProperties}
                title={`${a.name} (${a.hex})`}
                aria-label={a.name}
                onClick={() => ui.set({ accent: a.hex })}
              >
                {active && <Check size={14} />}
              </button>
            );
          })}
          {(() => {
            const cur = normalizeHex(ui.accent ?? DEFAULT_ACCENT);
            const isCustom = !APP_ACCENTS.some((a) => a.hex.toLowerCase() === cur);
            return (
              <label
                className={`accent-custom ${isCustom ? 'is-on' : ''}`}
                title="Выбрать любой свой акцентный цвет"
              >
                <span className="accent-custom__chip" style={isCustom ? { background: cur } : undefined} aria-hidden />
                <span>{isCustom ? cur.toUpperCase() : 'Свой цвет'}</span>
                <input
                  type="color"
                  value={cur}
                  aria-label="Свой акцентный цвет"
                  onChange={(e) => ui.set({ accent: e.target.value })}
                />
              </label>
            );
          })()}
        </div>
      </div>
      <div className="field">
        <span className="label">Вид программы (расположение панели)</span>
        <div className="layout-grid" role="radiogroup" aria-label="Вид программы">
          {LAYOUTS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={ui.layout === l.id}
              className={`layout-tile ${ui.layout === l.id ? 'is-on' : ''}`}
              onClick={() => ui.set({ layout: l.id })}
            >
              <span className={`layout-wire layout-wire--${l.id}`} aria-hidden>
                <span className="layout-wire__nav">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="layout-wire__body">
                  <b />
                  <b />
                </span>
              </span>
              <span className="layout-tile__meta">
                <b>{l.name}</b>
                <small>{l.hint}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
      <LogoField />
      <span className="label">Фон</span>
      <div className="bg-grid">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            className={`bg-tile ${bg.kind === 'preset' && bg.id === p.id ? 'is-on' : ''}`}
            style={{ background: p.css }}
            onClick={() => ui.set({ background: { kind: 'preset', id: p.id } })}
          >
            <span>{p.name}</span>
          </button>
        ))}
        <button className={`bg-tile ${bg.kind === 'file' ? 'is-on' : ''}`} onClick={() => file.current?.click()}>
          <span>{bg.kind === 'file' ? bg.name : 'Свой файл…'}</span>
          <small>картинка, GIF, видео</small>
        </button>
        {bg.kind === 'hero' && (
          <button className="bg-tile is-on" style={{ background: `url("${heroArt(bg.key)}") center 20% / cover, #222` }}>
            <span>{heroes?.heroes.find((h) => h.key === bg.key)?.name}</span>
          </button>
        )}
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*,video/mp4,video/webm"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > 400 * 1024 * 1024) return setFileErr('Файл больше 400 МБ — возьми поменьше.');
          setFileErr(null);
          await saveBackgroundFile(f);
          ui.set({ background: { kind: 'file', name: f.name, rev: Date.now() }, bgPos: { x: 50, y: 50 } });
        }}
      />
      {fileErr && <p className="small c-bad">{fileErr}</p>}
      <HeroSearch placeholder="Арт героя как фон…" onPick={(h) => ui.set({ background: { kind: 'hero', key: h.key }, bgPos: { x: 50, y: 20 } })} compact />
      {bg.kind !== 'preset' && <WallpaperFrame />}
      <Slider label="Размытие фона" value={ui.bgBlur} min={0} max={40} step={1} onChange={(bgBlur) => ui.set({ bgBlur })} format={(v) => `${v} px`} />
      <Slider label="Затемнение фона" value={ui.bgDim} min={0} max={0.8} step={0.05} onChange={(bgDim) => ui.set({ bgDim })} format={(v) => `${Math.round(v * 100)}%`} />
      <div className="field">
        <span className="label">Эффекты фона</span>
        <Segmented
          small
          value={ui.fx.kind}
          onChange={(kind) => ui.set({ fx: { ...ui.fx, kind } })}
          options={[
            { value: 'none', label: 'Нет' },
            { value: 'rain', label: 'Дождь' },
            { value: 'snow', label: 'Снег' },
            { value: 'stars', label: 'Звёзды' },
            { value: 'fog', label: 'Туман' },
            { value: 'particles', label: 'Частицы' },
          ]}
        />
      </div>
      {ui.fx.kind !== 'none' && (
        <Slider
          label="Интенсивность эффекта"
          value={ui.fx.intensity}
          min={0.1}
          max={1}
          step={0.05}
          onChange={(intensity) => ui.set({ fx: { ...ui.fx, intensity } })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
      )}
      {ui.fx.kind !== 'none' && fxBlocked && <p className="small warn">Эффект {fxBlocked}.</p>}
      <p className="hint">
        Лёгкая отрисовка поверх окна; сама выключается в оверлее, во время матча, в режиме производительности и когда в Windows
        отключены эффекты анимации.
      </p>
      <div className="field">
        <span className="label">Материал панелей</span>
        <Segmented small value={ui.material} onChange={(material) => ui.set({ material })} options={MATERIALS} />
      </div>
      <div className="field">
        <span className="label">Переход между вкладками</span>
        <Segmented
          small
          value={ui.pageAnim}
          onChange={(pageAnim) => {
            ui.set({ pageAnim });
            requestAnimationFrame(replayPageIn);
          }}
          options={PAGE_ANIMS}
        />
      </div>
      {(ui.performance || reducedMotion) && ui.pageAnim !== 'none' && (
        <p className="small warn">
          Сейчас переходов не видно: {ui.performance ? 'включён режим производительности' : 'в Windows отключены эффекты анимации'}.
        </p>
      )}
      <Toggle on={ui.tilt} onChange={(tilt) => ui.set({ tilt })} label="Карточки с объёмом (наклон и блик под курсором)" />
      <Toggle on={ui.sounds.on} onChange={(on) => ui.set({ sounds: { ...ui.sounds, on } })} label="Звуки: пик, бан, начало драфта" />
      {ui.sounds.on && (
        <>
          <Slider
            label="Громкость звуков"
            value={ui.sounds.volume}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(volume) => {
              ui.set({ sounds: { ...ui.sounds, volume } });
              play('pick', volume);
            }}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <Toggle on={ui.sounds.tabs} onChange={(tabs) => ui.set({ sounds: { ...ui.sounds, tabs } })} label="Тихий щелчок при смене вкладки" />
          <div className="row">
            {(
              [
                ['pick', 'Пик'],
                ['ban', 'Бан'],
                ['remove', 'Убрать'],
                ['start', 'Начало драфта'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} className="btn btn--sm btn--ghost" onClick={() => play(k, ui.sounds.volume)}>
                <Ti icon={Volume2} />
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      <Toggle
        on={ui.refraction}
        onChange={(refraction) => ui.set({ refraction })}
        label="Живое стекло с преломлением по краям (объёмная кромка и блики)"
      />
      <Toggle on={ui.performance} onChange={(performance) => ui.set({ performance })} label="Режим производительности (без размытия и анимаций)" />
    </Panel>
  );
}

/** The visible part of the user's picture, video or hero art: drag the preview to move it. */
function WallpaperFrame() {
  const { background: bg, bgPos, set } = useUi();
  const [src, setSrc] = useState<{ url: string; video: boolean } | null>(null);
  const [pos, setPos] = useState(bgPos);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; bx: number; by: number } | null>(null);
  useEffect(() => setPos(bgPos), [bgPos]);
  useEffect(() => {
    if (bg.kind === 'hero') {
      setSrc({ url: heroArt(bg.key), video: false });
      return;
    }
    if (bg.kind !== 'file') return setSrc(null);
    let url: string | null = null;
    let alive = true;
    loadBackgroundFile().then((blob) => {
      if (blob && alive) setSrc({ url: (url = URL.createObjectURL(blob)), video: blob.type.startsWith('video/') });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bg]);
  if (!src) return null;
  const clamp = (v: number) => Math.min(100, Math.max(0, v));
  const style = { objectPosition: `${pos.x}% ${pos.y}%` };
  return (
    <div className="wall-frame">
      <div
        ref={box}
        className="wall-frame__box"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, bx: pos.x, by: pos.y };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          const r = box.current?.getBoundingClientRect();
          if (!d || !r) return;
          // dragging the picture right shows more of its left side: the position goes down
          setPos({ x: clamp(d.bx - ((e.clientX - d.x) / r.width) * 100), y: clamp(d.by - ((e.clientY - d.y) / r.height) * 100) });
        }}
        onPointerUp={() => {
          if (drag.current) set({ bgPos: { x: Math.round(pos.x), y: Math.round(pos.y) } });
          drag.current = null;
        }}
      >
        {src.video ? (
          <video src={src.url} style={style} muted loop autoPlay playsInline />
        ) : (
          <img src={src.url} style={style} alt="" draggable={false} />
        )}
      </div>
      <p className="hint">Перетащи картинку, чтобы выбрать видимую часть обоев.</p>
    </div>
  );
}

/** The app's icon everywhere Windows lets us change it: the built-in one or the user's picture. */
function LogoField() {
  const logo = useUi((s) => s.logo);
  const set = useUi((s) => s.set);
  const url = useLogoUrl();
  const applied = useIconResult();
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="field">
      <span className="label">Значок приложения</span>
      <div className="logo-field">
        {url ? <img className="logo-field__preview" src={url} alt="" /> : <span className="brand-logo logo-field__preview"><BrandMark /></span>}
        <button className="btn btn--sm" onClick={() => input.current?.click()}>
          Своя картинка…
        </button>
        {logo.kind === 'file' && (
          <button className="btn btn--sm" onClick={() => set({ logo: { kind: 'default' } })}>
            Вернуть стандартную
          </button>
        )}
      </div>
      <p className="hint">
        Рядом с названием, у главного окна и оверлея (панель задач, Alt+Tab), в трее и на наших ярлыках: рабочий стол, «Пуск», закреплённый
        значок на панели задач. Для значков — первый кадр GIF, обрезка по центру.
      </p>
      {applied.busy && <p className="hint">Меняю значки…</p>}
      {!applied.busy && applied.result && (
        <p className="hint">
          {applied.result.shortcuts.length
            ? `Ярлыки обновлены: ${applied.result.shortcuts.join(', ')}.`
            : 'Ярлыков приложения не нашлось — окна и трей уже со значком.'}
        </p>
      )}
      {(applied.error || applied.result?.error) && <p className="c-bad small">{applied.error ?? applied.result?.error}</p>}
      <p className="hint">
        Если на панели задач остался старый значок: открепи приложение (правый клик → «Открепить от панели задач») и закрепи снова. Значок самого
        файла «Dota Drafter.exe» в папке установки не меняется — Windows берёт его из программы.
      </p>
      {err && <p className="c-bad small">{err}</p>}
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > 20 * 1024 * 1024) return setErr('Файл больше 20 МБ — возьми поменьше.');
          try {
            await createImageBitmap(f); // not a picture -> fail here, not in the title bar
          } catch {
            return setErr('Не получилось прочитать картинку.');
          }
          setErr(null);
          await saveFile(LOGO_KEY, f);
          set({ logo: { kind: 'file', key: `${f.name}:${f.size}:${Date.now()}` } });
        }}
      />
    </div>
  );
}

interface GsiStatus {
  port: number;
  dota_found: boolean;
  installed: boolean;
  path?: string;
  other_cfgs?: string[];
  last_seen: number | null;
  match_id: string | null;
  has_draft_block: boolean;
  game_state: string | null;
  team: string | null;
  hero_id: number | null;
  phase: string | null;
}

const STATE_RU: Record<string, string> = {
  DOTA_GAMERULES_STATE_HERO_SELECTION: 'выбор героев',
  DOTA_GAMERULES_STATE_STRATEGY_TIME: 'стратегия',
  DOTA_GAMERULES_STATE_PRE_GAME: 'перед стартом',
  DOTA_GAMERULES_STATE_GAME_IN_PROGRESS: 'игра идёт',
  DOTA_GAMERULES_STATE_POST_GAME: 'матч окончен',
};

/** My Steam32 id (Friend ID) and the Stratz token: set at first start, changeable here any time. */
function AccountCard() {
  const qc = useQueryClient();
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api<{ account_id: number | null; has_stratz_token: boolean; has_steam_key?: boolean }>('/setup'),
  });
  const [acc, setAcc] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [steamKey, setSteamKey] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      const id = Number((acc ?? '').replace(/\D/g, ''));
      await api('/setup', {
        method: 'PUT',
        body: { account_id: acc === null ? null : id || null, stratz_token: token.trim() || null, steam_key: steamKey.trim() || null },
      });
      if (acc !== null && id) await api('/me/refresh', { method: 'POST' });
    },
    onSuccess: () => {
      setToken('');
      setSteamKey('');
      setAcc(null);
      qc.invalidateQueries();
    },
  });
  const s = setup.data;
  return (
    <Section>
      <div className="panel__head">
        <h2>
          <Ti icon={KeyRound} />
          Аккаунт
        </h2>
        {s && <span className="pill">{s.account_id ? `id ${s.account_id}` : 'не указан'}</span>}
      </div>
      <label className="field">
        <span className="label">Steam ID (Friend ID из профиля Доты)</span>
        <input
          className="input"
          inputMode="numeric"
          value={acc ?? (s?.account_id ? String(s.account_id) : '')}
          onChange={(e) => setAcc(e.target.value)}
          placeholder="например 1477734386"
        />
      </label>
      <label className="field">
        <span className="label">Токен Stratz {s?.has_stratz_token && <span className="muted">— есть, впиши новый, чтобы заменить</span>}</span>
        <input
          className="input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="stratz.com/api → вход через Steam → токен"
        />
      </label>
      <label className="field">
        <span className="label">
          Ключ Steam Web API {s?.has_steam_key && <span className="muted">— есть, впиши новый, чтобы заменить</span>}
        </span>
        <input
          className="input"
          type="password"
          value={steamKey}
          onChange={(e) => setSteamKey(e.target.value)}
          placeholder="steamcommunity.com/dev/apikey → домен любой → 32 знака"
        />
      </label>
      <div className="row">
        <button className="btn btn--accent" onClick={() => save.mutate()} disabled={save.isPending || (acc === null && !token.trim() && !steamKey.trim())}>
          {save.isPending ? 'Сохраняю…' : 'Сохранить'}
        </button>
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <p className="hint">Хранится только у тебя в .env. Нужен для истории матчей и твоего пула; токен — для позиций, билдов и линий; ключ Steam — для руководств из мастерской на странице героя.</p>
    </Section>
  );
}

function GsiCard() {
  const qc = useQueryClient();
  const heroes = useHeroes().data;
  const status = useQuery({ queryKey: ['gsi'], queryFn: () => api<GsiStatus>('/gsi/status'), refetchInterval: 5000 });
  const install = useMutation({
    mutationFn: () => api<{ path: string; removed: string[] }>('/gsi/install', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['gsi'] }),
  });
  useEffect(() => subscribe((e) => e.type === 'gsi' && qc.invalidateQueries({ queryKey: ['gsi'] })), [qc]);
  const s = status.data;
  const fresh = s?.last_seen && Date.now() / 1000 - s.last_seen < 30;
  return (
    <Section>
      <div className="panel__head">
        <h2>
          <Ti icon={Plug} />
          Интеграция с игрой
        </h2>
        <span className={`pill ${fresh ? 'c-good' : ''}`}>{fresh ? 'Дота на связи' : 'нет данных'}</span>
      </div>
      {s && !s.dota_found && <ErrorBox error="Не нашёл установку Dota 2." />}
      {s?.dota_found && (
        <>
          <p className="hint">
            Game State Integration — официальный способ Valve: игра сама присылает стадию матча, твою сторону и героя.
            Память игры не читается, файлы игры не меняются — добавляется только конфиг в папку gamestate_integration. (Сетки героев — отдельная карточка ниже: это твой файл в Steam, он пишется только по кнопке.)
          </p>
          {s.installed ? (
            <p className="muted">Конфиг установлен (порт {s.port}). После установки Доту нужно один раз перезапустить.</p>
          ) : (
            <button className="btn btn--accent" onClick={() => install.mutate()} disabled={install.isPending}>
              Установить конфиг GSI
            </button>
          )}
          {install.data?.removed.length ? <p className="hint">Удалён старый конфиг: {install.data.removed.join(', ')}</p> : null}
          {install.error && <ErrorBox error={install.error} />}
          {s.last_seen && (
            <dl className="kv">
              <dt>Стадия</dt>
              <dd>{STATE_RU[s.game_state ?? ''] ?? s.game_state ?? '—'}</dd>
              <dt>Сторона</dt>
              <dd>{s.team ?? '—'}</dd>
              <dt>Мой герой</dt>
              <dd>{s.hero_id ? heroes?.byId.get(s.hero_id)?.name : '—'}</dd>
              <dt>Драфт от игры</dt>
              <dd>{s.has_draft_block ? 'приходит' : 'не приходит (вводи вручную или читай с экрана)'}</dd>
            </dl>
          )}
        </>
      )}
    </Section>
  );
}

interface CollectStatus {
  enabled: boolean;
  limit_mb: number;
  used_mb: number;
  drafts: number;
  frames: number;
  labeled_drafts: number;
  error: string | null;
}

function VisionCard() {
  const go = useUi((s) => s.go);
  const settings = useSettings().data;
  const save = useSaveSettings();
  const status = useQuery({
    queryKey: ['vision'],
    queryFn: () =>
      api<{
        enabled: boolean;
        cautious: boolean;
        calibrated: boolean;
        calibration_auto: boolean;
        layout_base: 'default' | 'manual' | 'auto';
        fits: string[];
        labeled_frames: number;
        error: string | null;
        collect: CollectStatus;
        auto: {
          proven: boolean;
          last: { evaluation?: { precision: number | null; frames: number; drafts: number; filled: number } } | null;
          rule: { drafts: number; frames: number; filled: number };
        };
      }>('/vision/status'),
  });
  const qc = useQueryClient();
  const s = status.data;
  const c = s?.collect;
  const ev = s?.auto.last?.evaluation;
  const toggle = useMutation({
    mutationFn: (on: boolean) => api('/vision/enable', { body: { on } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['vision'] }),
  });
  return (
    <Section>
      <div className="panel__head">
        <h2>
          <Ti icon={ScanEye} />
          Чтение драфта с экрана
        </h2>
        <span className="pill">{!s?.enabled ? 'выключено' : s.cautious ? 'учится' : 'включено'}</span>
      </div>
      <p className="hint">
        Во время выбора героев программа смотрит на окно Доты (как скриншот, без памяти игры) и сама вписывает героев на доску.
        Калибровка не нужна: рамки берутся из профиля под разрешение окна и подгоняются по первым кадрам с героями. Твоя правка
        слота всегда важнее, а после каждого драфта программа учится на том, что в итоге стоит на доске, — так она запоминает,
        как портреты выглядят именно у тебя.
      </p>
      <Toggle on={!!s?.enabled} onChange={(on) => toggle.mutate(on)} label={<b>Читать драфт с экрана</b>} />
      {s?.enabled && (
        <p className="small">
          {s.cautious
            ? `Пока учится: вписывает героя, только когда уверено, и после трёх одинаковых кадров — лучше пустой слот, чем чужой герой. Станет смелее после ${s.auto.rule.drafts} драфтов, ${s.auto.rule.frames} кадров и ${s.auto.rule.filled} героев с точностью от 98%${ev ? ` (сейчас: ${ev.drafts} драфтов, ${ev.frames} кадров, ${ev.filled} героев${ev.precision !== null ? `, ${Math.round(ev.precision * 1000) / 10}%` : ''})` : ''}.`
            : 'Точность на твоих драфтах подтверждена: вписывает героев сразу.'}
        </p>
      )}
      {toggle.error && <ErrorBox error={toggle.error} />}
      <Toggle
        on={settings?.vision_collect ?? true}
        onChange={(vision_collect) => settings && save.mutate({ ...settings, vision_collect })}
        label="Собирать кадры драфта для проверки точности (во время выбора героев)"
      />
      <Slider
        label="Место под кадры"
        value={settings?.vision_collect_mb ?? 500}
        min={100}
        max={3000}
        step={100}
        onChange={(vision_collect_mb) => settings && save.mutate({ ...settings, vision_collect_mb })}
        format={(v) => `${v} МБ`}
      />
      <p className="muted small">
        Собрано: {c?.drafts ?? 0} драфтов, {c?.frames ?? 0} кадров, {c?.used_mb ?? 0} МБ; с разметкой из доски драфта: {c?.labeled_drafts ?? 0}.
        {c?.error ? ` Последняя ошибка: ${c.error}` : ''}
      </p>
      <p className="muted small">
        Рамки: {s?.layout_base === 'manual' ? 'твои ручные (пересчитываются под другие разрешения)' : s?.layout_base === 'auto' ? 'найдены по кадру с героями' : 'встроенный профиль'}
        {s?.fits.length ? ` · подогнаны по кадру: ${s.fits.map((f) => f.replace('x', '×')).join(', ')}` : ''} · подтверждено в мастере:{' '}
        {s?.labeled_frames ?? 0}
        {ev && ev.precision !== null ? ` · точность ${Math.round(ev.precision * 1000) / 10}% на ${ev.frames} кадрах` : ''}
      </p>
      <button className="btn btn--accent" onClick={() => go('vision')}>
        Проверить чтение
      </button>
    </Section>
  );
}

function HotkeyField({ label, value, onChange, dotaKeys }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  dotaKeys: Set<string>;
}) {
  const [recording, setRecording] = useState(false);
  const busy = dotaKeys.has(dotaKeyName(value));
  const noMods = !value.includes('+');
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="hotkey">
        <button
          className={`btn hotkey__btn ${recording ? 'is-rec' : ''}`}
          onClick={() => setRecording(true)}
          onBlur={() => setRecording(false)}
          onKeyDown={(e) => {
            if (!recording) return;
            e.preventDefault();
            if (e.key === 'Escape') return setRecording(false);
            const combo = comboFromEvent(e.nativeEvent);
            if (combo) {
              onChange(combo);
              setRecording(false);
            }
          }}
        >
          {recording ? 'Нажми сочетание…' : value}
        </button>
        {(busy || noMods) && (
          <span className="hotkey__warn">
            {noMods ? 'без Ctrl/Alt/Shift клавиша пропадёт в игре' : `${dotaKeyName(value)} занята в Доте — сочетание может мешать`}
          </span>
        )}
      </div>
    </div>
  );
}

function OverlayCard() {
  const ui = useUi();
  const ov = ui.overlay;
  const setOv = (patch: Partial<typeof ov>) => ui.set({ overlay: { ...ov, ...patch } });
  const hotkeyError = useHotkeyStatus((s) => s.error);
  const keys = useQuery({ queryKey: ['dota-keys'], queryFn: () => api<{ keys: string[] }>('/dota/keybinds') });
  const display = useQuery({
    queryKey: ['dota-display'],
    queryFn: () => api<{ found: boolean; label?: string; width?: number; height?: number; fullscreen?: boolean }>('/dota/display'),
  });
  const dotaKeys = useMemo(() => new Set(keys.data?.keys ?? []), [keys.data]);
  return (
    <Section>
      <div className="panel__head">
        <h2>
          <Ti icon={AppWindow} />
          Оверлей
        </h2>
        <button className="btn btn--accent" onClick={() => toggleOverlay()}>
          Показать / скрыть
        </button>
      </div>
      {display.data?.found && (
        <p className={display.data.fullscreen ? 'error-box' : 'hint'}>
          Дота: {display.data.width}×{display.data.height}, {display.data.label}.
          {display.data.fullscreen
            ? ' Поверх эксклюзивного полноэкранного режима оверлей не виден: включи «Окно без рамки» в настройках видео Доты.'
            : ' Оверлей будет поверх игры.'}
        </p>
      )}
      <HotkeyField label="Показать / скрыть" value={ov.toggle} onChange={(toggle) => setOv({ toggle })} dotaKeys={dotaKeys} />
      <HotkeyField label="Сквозные клики вкл/выкл" value={ov.interact} onChange={(interact) => setOv({ interact })} dotaKeys={dotaKeys} />
      {hotkeyError && <ErrorBox error={hotkeyError} />}
      <div className="field">
        <span className="label">Стекло поверх игры</span>
        <Segmented
          small
          value={ov.effect}
          onChange={(effect) => setOv({ effect })}
          options={[
            { value: 'acrylic', label: 'Acrylic (размытие игры)' },
            { value: 'tint', label: 'Тонировка (легче)' },
          ]}
        />
      </div>
      <div className="field">
        <span className="label">Режим</span>
        <Segmented
          small
          value={ov.mode}
          onChange={(mode) => setOv({ mode })}
          options={[
            { value: 'auto', label: 'Авто', title: 'Драфт во время выбора героев, «Игра» после начала матча' },
            { value: 'draft', label: 'Драфт' },
            { value: 'build', label: 'Игра', title: 'Билд, план и линия' },
          ]}
        />
      </div>
      <Slider label="Непрозрачность" value={ov.opacity} min={0.35} max={1} step={0.05} onChange={(opacity) => setOv({ opacity })} format={(v) => `${Math.round(v * 100)}%`} />
      <Toggle on={ov.autoShow} onChange={(autoShow) => setOv({ autoShow })} label="Показывать оверлей, когда начался выбор героев (GSI)" />
      <Toggle
        on={ov.hints}
        onChange={(hints) => setOv({ hints })}
        label="Подсказки в игре: следующий предмет и сколько золота не хватает, таймеры рун и лотосов, ночь, выкуп"
      />
      <Toggle
        on={ov.syncDotaBuild !== false}
        onChange={(syncDotaBuild) => setOv({ syncDotaBuild })}
        label="Синхронизация билда из Dota 2 (брать выбранный тобой гайд из Доты, а не общий билд Stratz)"
      />
      <Toggle on={ov.autoPerf} onChange={(autoPerf) => setOv({ autoPerf })} label="Во время матча — режим производительности (без Acrylic и анимаций)" />
      <div className="field">
        <span className="label">Виджеты поверх игры в матче (маленькие окна у миникарты и у золота)</span>
        {WIDGET_KINDS.map((k) => (
          <Toggle
            key={k}
            on={k === 'media' && ov.widgets?.media === undefined ? ov.mediaBar !== false : widgetOn(ov.widgets, k)}
            onChange={(v) => setOv({ widgets: { ...ov.widgets, [k]: v } })}
            label={WIDGET_NAMES[k]}
          />
        ))}
        <Slider
          label="Масштаб виджетов (также можно менять на каждом виджете отдельно кнопками − / +)"
          value={Math.round((ov.widgetScale ?? 1) * 100)}
          min={60}
          max={130}
          step={1}
          format={(v) => `${v}%`}
          onChange={(v) => setOv({ widgetScale: v / 100, widgetScales: {} })}
        />
        <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {WIDGET_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="btn btn--sm"
              title={p.hint}
              onClick={() =>
                setOv({
                  widgets: { ...p.widgets },
                  widgetScale: p.widgetScale,
                  widgetScales: {},
                  mediaCompact: p.mediaCompact,
                })
              }
            >
              Пресет: {p.label}
            </button>
          ))}
        </div>
        <p className="hint">
          Клики проходят сквозь виджеты в игру (кроме плеера — он всегда кликабельный). Чтобы спокойно расставить и подогнать размер виджетов вне матча, включи «Тестовый режим HUD» ниже.
        </p>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className={`btn btn--sm ${ov.testWidgets ? 'btn--accent' : ''}`}
            onClick={() => setOv({ testWidgets: !ov.testWidgets })}
          >
            {ov.testWidgets ? (
              <>
                <Check size={12} /> Закрыть тестовый режим HUD
              </>
            ) : (
              'Расставить виджеты сейчас (тест HUD)'
            )}
          </button>
          <button type="button" className="btn btn--sm" onClick={() => resetWidgetPlaces()}>
            Расставить виджеты заново
          </button>
        </div>
      </div>
      <div className="field">
        <span className="label">Тайминги карты (GSI) — что напоминать над скиллами</span>
        {ALERT_EVENT_LABELS.map((ev) => (
          <Toggle
            key={ev.key}
            on={alertEventOn(ov.alerts, ev.key)}
            onChange={(v) => setOv({ alerts: { ...(ov.alerts ?? {}), [ev.key]: v } })}
            label={`${ev.label} — ${ev.hint}`}
          />
        ))}
      </div>
      <p className="hint">
        «Авто»: на стадии драфта — подсказки, с началом матча — билд против врагов (после подключения GSI на этапе 5).
        Позиция и размер оверлея запоминаются.
      </p>
    </Section>
  );
}

function AdviceCard() {
  const s = useSettings().data;
  const save = useSaveSettings();
  const [draft, setDraft] = useState<Settings | null>(null);
  useEffect(() => setDraft(s ?? null), [s]);
  if (!draft) return null;
  const upd = (patch: Partial<Settings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    save.mutate(next);
  };
  return (
    <Section>
      <h2>
        <Ti icon={Lightbulb} />
        Подсказки
      </h2>
      <div className="field">
        <span className="label">Моя позиция по умолчанию</span>
        <Segmented value={draft.pos} onChange={(pos) => upd({ pos })} options={[1, 2, 3, 4, 5].map((p) => ({ value: p, label: String(p) }))} />
      </div>
      <Toggle on={draft.use_comfort} onChange={(use_comfort) => upd({ use_comfort })} label="Учитывать мой опыт на героях" />
      <Slider
        label="Вес личного опыта"
        value={draft.comfort_weight}
        min={0}
        max={1}
        step={0.05}
        onChange={(comfort_weight) => upd({ comfort_weight })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <p className="hint">
        По твоей истории первая игра на новом герое выигрывается заметно реже. В оценку идёт эта доля эффекта: часть его
        объясняется тем, что новых героев чаще пробуют в неудачных драфтах.
      </p>
      <Slider label="Тир-лист за дней" value={draft.tier_days} min={3} max={30} step={1} onChange={(tier_days) => upd({ tier_days })} />
      {save.error && <ErrorBox error={save.error} />}
    </Section>
  );
}

/** The window and Windows: tray on close, launch with Windows, Discord Rich Presence, and 1-file backup. */
function AppCard() {
  const ui = useUi();
  const auto = useQuery({ queryKey: ['autostart'], queryFn: autostartEnabled });
  const rpc = useQuery({
    queryKey: ['discord-rpc'],
    queryFn: () =>
      api<{
        enabled: boolean;
        connected: boolean;
        error: string | null;
        activity?: { details?: string; state?: string } | null;
      }>('/discord-rpc/status'),
    refetchInterval: 5_000,
    retry: false,
  });
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: setAutostart,
    onSettled: () => qc.invalidateQueries({ queryKey: ['autostart'] }),
  });
  const rpcMut = useMutation({
    mutationFn: (enabled: boolean) =>
      api<{
        enabled: boolean;
        connected: boolean;
        error: string | null;
        activity?: { details?: string; state?: string } | null;
      }>('/discord-rpc', { method: 'PUT', body: { enabled } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['discord-rpc'] }),
  });
  const [backupMsg, setBackupMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const exportBackup = async () => {
    try {
      const storage: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) storage[k] = localStorage.getItem(k) ?? '';
      }
      let backendSettings: Record<string, unknown> | null = null;
      try {
        backendSettings = await api<Record<string, unknown>>('/settings');
      } catch {
        backendSettings = null;
      }
      const payload = {
        app: 'dota-drafter',
        version: 1,
        exported_at: new Date().toISOString(),
        storage,
        settings: backendSettings,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dota-drafter-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupMsg({ kind: 'ok', text: `Бэкап сохранён (${Object.keys(storage).length} разделов интерфейса и настроек).` });
    } catch (e) {
      setBackupMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const importBackup = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text()) as { app?: string; storage?: Record<string, string>; settings?: Record<string, unknown> | null };
      if (raw?.app !== 'dota-drafter' || typeof raw.storage !== 'object' || !raw.storage) {
        throw new Error('Это не файл бэкапа Dota Drafter.');
      }
      for (const [k, v] of Object.entries(raw.storage)) {
        if (typeof v === 'string') localStorage.setItem(k, v);
      }
      if (raw.settings && typeof raw.settings === 'object') {
        try {
          await api('/settings', { method: 'PUT', body: raw.settings });
        } catch {
          // keep UI restore even if backend settings schema differs slightly
        }
      }
      setBackupMsg({ kind: 'ok', text: 'Настройки восстановлены — перезагружаю интерфейс…' });
      setTimeout(() => window.location.reload(), 650);
    } catch (e) {
      setBackupMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <Section>
      <h2>
        <Ti icon={Monitor} />
        Приложение
      </h2>
      <Toggle on={ui.closeToTray} onChange={(closeToTray) => ui.set({ closeToTray })} label="Сворачивать в трей при закрытии окна" />
      <Toggle
        on={!!auto.data}
        onChange={(on) => toggle.mutate(on)}
        label={auto.data === null ? 'Запускать вместе с Windows (только в установленном приложении)' : 'Запускать вместе с Windows (сразу в трей)'}
      />
      <Toggle
        on={!!rpc.data?.enabled}
        onChange={(on) => rpcMut.mutate(on)}
        label="Discord Rich Presence (показывать в Discord: смотрит героя, драфтит, матч и т.д.)"
      />
      {rpc.data?.enabled && (
        <p className={`small ${rpc.data.connected ? 'c-good' : 'muted'}`}>
          {rpc.data.connected
            ? `Подключён к Discord${rpc.data.activity?.details ? ` · сейчас: ${rpc.data.activity.details}` : '.'}`
            : rpc.data.error ?? 'Ожидаю запущенный Discord Desktop…'}
        </p>
      )}
      {toggle.error && <ErrorBox error={toggle.error} />}
      <p className="hint">
        Значок в трее: клик — показать окно, правый клик — меню (показать, оверлей вкл/выкл, выход). «Выход» в меню трея
        закрывает приложение совсем.
      </p>
      <div className="field">
        <span className="label">Резервная копия настроек программы (стили, виджеты, сетки)</span>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn--sm" onClick={() => void exportBackup()}>
            <Ti icon={Download} />
            Скачать бэкап (.json)
          </button>
          <label className="btn btn--sm btn--ghost">
            <Ti icon={Upload} />
            Восстановить из файла…
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void importBackup(f);
              }}
            />
          </label>
        </div>
        {backupMsg && <p className={`small ${backupMsg.kind === 'err' ? 'c-bad' : 'c-good'}`}>{backupMsg.text}</p>}
      </div>
      <button className="btn btn--sm" onClick={openWizard}>
        <Ti icon={Wand} />
        Пройти первую настройку заново
      </button>
    </Section>
  );
}

function DataCard() {
  const health = useHealth().data;
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api<Job[]>('/jobs') });
  const [lines, setLines] = useState<string[]>([]);
  const running = jobs.data?.find((j) => j.kind === 'refresh' && j.status === 'running');
  const last = jobs.data?.find((j) => j.kind === 'refresh');
  const start = useMutation({
    mutationFn: () => api<Job>('/data/refresh', { method: 'POST' }),
    onSuccess: (j) => {
      setLines(j.log);
      qc.invalidateQueries({ queryKey: ['jobs'] });
    },
  });
  useEffect(
    () =>
      subscribe((e) => {
        if (e.type !== 'job' || e.kind !== 'refresh') return;
        if (typeof e.line === 'string') setLines((xs) => [...xs.slice(-300), e.line as string]);
        if (e.status !== 'running') qc.invalidateQueries();
      }),
    [qc],
  );
  const shown = lines.length ? lines : last?.log ?? [];
  return (
    <Section>
      <h2>
        <Ti icon={Database} />
        Данные
      </h2>
      {health && (
        <dl className="kv">
          <dt>Патч</dt>
          <dd>{health.patch}</dd>
          <dt>Матчей в базе</dt>
          <dd>
            {health.matches
              ? health.matches.toLocaleString('ru')
              : health.model_trained
                ? 'нет: база матчей не входит в установщик (модель уже обучена). «Обновить данные после патча» скачает её'
                : 'нет: нажми «Обновить данные после патча»'}
          </dd>
          <dt>Модель обучена</dt>
          <dd>{health.model_trained ?? 'нет'}</dd>
          <dt>Stratz</dt>
          <dd>{health.stratz ? 'токен есть' : 'нет токена (Настройки → Аккаунт)'}</dd>
          <dt>Аккаунт</dt>
          <dd>{health.account_id ?? 'не указан'}</dd>
        </dl>
      )}
      <button className="btn btn--accent" onClick={() => start.mutate()} disabled={!!running || start.isPending}>
        {running ? 'Обновляю…' : 'Обновить данные после патча'}
      </button>
      <p className="hint">Константы, новые матчи, пересчёт модели (около 15 минут), Stratz и твоя история.</p>
      {start.error && <ErrorBox error={start.error} />}
      {last?.status === 'failed' && <ErrorBox error={last.error} />}
      {shown.length > 0 && <pre className="joblog">{shown.slice(-14).join('\n')}</pre>}
    </Section>
  );
}

interface AiStatusDto {
  provider: 'auto' | 'groq' | 'gemini' | 'openrouter' | 'openai' | 'local';
  active: string;
  model: string;
  configured: { groq: boolean; gemini: boolean; openrouter: boolean; openai: boolean };
  has_cloud_key: boolean;
}

function AiCoachSettingsCard() {
  const qc = useQueryClient();
  const st = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<AiStatusDto>('/ai/status'),
  });
  const [provider, setProvider] = useState<AiStatusDto['provider']>('auto');
  const [groqKey, setGroqKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (st.data?.provider) setProvider(st.data.provider);
  }, [st.data?.provider]);

  const save = useMutation({
    mutationFn: () =>
      api<AiStatusDto>('/ai/settings', {
        method: 'POST',
        body: {
          provider,
          ...(groqKey.trim() ? { groq_key: groqKey.trim() } : {}),
          ...(geminiKey.trim() ? { gemini_key: geminiKey.trim() } : {}),
          ...(openrouterKey.trim() ? { openrouter_key: openrouterKey.trim() } : {}),
          ...(openaiKey.trim() ? { openai_key: openaiKey.trim() } : {}),
        },
      }),
    onSuccess: (res) => {
      setGroqKey('');
      setGeminiKey('');
      setOpenrouterKey('');
      setOpenaiKey('');
      setSavedMsg(`Сохранено · активен режим: ${res.active} (${res.model})`);
      qc.invalidateQueries({ queryKey: ['ai-status'] });
    },
  });

  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; message: string }>('/ai/test', { method: 'POST' }),
  });

  const c = st.data?.configured;

  return (
    <Section>
      <h2>
        <Ti icon={Sparkles} />
        ИИ-коуч (бесплатный ключ или локально)
      </h2>
      <p className="hint">
        ИИ разбирает конкретный 5v5 драфт и предлагает точный порядок ситуативных предметов с кнопкой «+ В план».
        <b> Покупать ничего не нужно:</b> без ключа работает встроенный локальный движок, а для живой нейросети бери 100% бесплатный ключ без привязки карты:
      </p>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <ExternalLink href="https://console.groq.com/keys" className="btn btn--sm btn--accent">
          1. Groq — бесплатно, без карты (0.7 сек)
        </ExternalLink>
        <ExternalLink href="https://aistudio.google.com/apikey" className="btn btn--sm">
          2. Google AI Studio — Gemini Flash бесплатно
        </ExternalLink>
        <ExternalLink href="https://openrouter.ai/keys" className="btn btn--sm btn--ghost">
          3. OpenRouter (:free)
        </ExternalLink>
      </div>
      <div className="field">
        <span className="label">Провайдер (сейчас активен: {st.data?.active ?? '…'})</span>
        <Segmented
          small
          value={provider}
          onChange={setProvider}
          options={[
            { value: 'auto', label: 'Авто' },
            { value: 'groq', label: 'Groq' },
            { value: 'gemini', label: 'Gemini' },
            { value: 'openrouter', label: 'OpenRouter' },
            { value: 'local', label: 'Локально' },
          ]}
        />
      </div>
      <div className="field">
        <span className="label">
          Groq API Key {c?.groq ? <span className="c-good">· сохранён</span> : '(gsk_…)'}
        </span>
        <input
          className="input"
          type="password"
          value={groqKey}
          placeholder={c?.groq ? 'Ключ уже сохранён (вставь новый, чтобы заменить)' : 'Вставь ключ gsk_… с console.groq.com/keys'}
          onChange={(e) => setGroqKey(e.target.value)}
        />
      </div>
      <div className="field">
        <span className="label">
          Google Gemini API Key {c?.gemini ? <span className="c-good">· сохранён</span> : '(AIza…)'}
        </span>
        <input
          className="input"
          type="password"
          value={geminiKey}
          placeholder={c?.gemini ? 'Ключ уже сохранён (вставь новый, чтобы заменить)' : 'Вставь ключ AIza… с aistudio.google.com/apikey'}
          onChange={(e) => setGeminiKey(e.target.value)}
        />
      </div>
      <div className="field">
        <span className="label">
          OpenRouter / OpenAI Key (по желанию) {c?.openrouter || c?.openai ? <span className="c-good">· сохранён</span> : ''}
        </span>
        <input
          className="input"
          type="password"
          value={openrouterKey || openaiKey}
          placeholder="sk-or-… (OpenRouter) или sk-… (OpenAI)"
          onChange={(e) => {
            const v = e.target.value;
            if (v.startsWith('sk-or-')) {
              setOpenrouterKey(v);
              setOpenaiKey('');
            } else {
              setOpenaiKey(v);
              setOpenrouterKey('');
            }
          }}
        />
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn--accent btn--sm" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Сохраняю…' : 'Сохранить настройки ИИ'}
        </button>
        <button type="button" className="btn btn--sm" disabled={test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? 'Проверяю…' : 'Проверить ключ'}
        </button>
      </div>
      {savedMsg && <p className="small c-good">{savedMsg}</p>}
      {test.data && <p className={`small ${test.data.ok ? 'c-good' : 'c-bad'}`}>{test.data.message}</p>}
      {save.error && <ErrorBox error={save.error} />}
    </Section>
  );
}

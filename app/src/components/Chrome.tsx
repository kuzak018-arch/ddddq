/** Window chrome: the top bar (logo, tab pill, my position, settings, window buttons) and the
 * wallpaper behind everything (picture, GIF, video, hero art or a built-in one). */
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowLeft, ArrowRight, ChartColumnIncreasing, Palette, Search, Settings, Shield, Swords, User, type LucideIcon } from './glyphs';
import { openSearch } from './CommandPalette';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { useHealth } from '../api/hooks';
import { useLogoUrl } from '../lib/appIcon';
import { blurPicture, loadPicture, setGlassPicture, type Material } from '../lib/glassBackdrop';
import { lightVeilFor, lumaOfBlob, lumaOfUrl, veilFor } from '../lib/wallLuma';
import { useResolvedTheme } from '../lib/theme';
import { useUpdate } from '../lib/updates';
import { useDraft } from '../state/draft';
import { useMyPos } from '../state/myPos';
import { loadBackgroundFile } from '../state/bgstore';
import { useUi, type Background, type Page } from '../state/ui';
import { POS_ROLE, RoleIcon } from './DotaIcons';
import { DEMO, DEMO_PAGES } from '../demo/api';
import { Glass } from './Glass';
import { IconClose, IconMax, IconMin, IconSettings, Ti } from './Icons';

/** The tab pill: four tabs. «Герои» holds the hero's overview, build and top players' games
 * (one hero for all three), «Мета» the tier list and the patches; «Оформление» and the settings
 * are the round buttons on the right. */
export const NAV: { page: Page; label: string; icon: LucideIcon; also?: Page[] }[] = [
  { page: 'draft', label: 'Драфт', icon: Swords },
  { page: 'hero', label: 'Герои', icon: Shield, also: ['builds', 'top'] },
  { page: 'meta', label: 'Мета', icon: ChartColumnIncreasing, also: ['patches'] },
  { page: 'profile', label: 'Профиль', icon: User },
];

const PAGE_TITLES: Record<Page, string> = {
  draft: 'Драфт',
  hero: 'Герои',
  builds: 'Герои · Билд',
  top: 'Герои · Игры топов',
  meta: 'Мета',
  patches: 'Мета · Патчи',
  profile: 'Профиль',
  grids: 'Оформление',
  settings: 'Настройки',
  vision: 'Настройки · Чтение экрана',
};

function WindowButtons() {
  const win = isTauri() ? getCurrentWindow() : null;
  if (!win) return null;
  return (
    <div className="winbtns">
      <button className="winbtn" aria-label="Свернуть" onClick={() => win.minimize()}>
        <IconMin />
      </button>
      <button className="winbtn" aria-label="Развернуть" onClick={() => win.toggleMaximize()}>
        <IconMax />
      </button>
      <button className="winbtn winbtn--close" aria-label="Закрыть" onClick={() => win.close()}>
        <IconClose />
      </button>
    </div>
  );
}

/** Vertical navigation sidebar or compact icon rail (used for «Слева», «Док слева», «Справа»). */
export function SideNav({ side, compact, floating, showWinBtns }: { floating?: boolean; side: 'left' | 'right'; compact?: boolean; showWinBtns?: boolean }) {
  const health = useHealth().data;
  const logo = useLogoUrl();
  const page = useUi((s) => s.page);
  const go = useUi((s) => s.go);
  const update = useUpdate((s) => (s.check?.newer ? s.check.latest : null));
  const navItems = DEMO ? NAV.filter((n) => DEMO_PAGES.includes(n.page)) : NAV;
  const extraItems: { page: Page; label: string; icon: LucideIcon; also?: Page[]; keyIdx: number; dot?: boolean; title: string }[] = DEMO
    ? []
    : [
        {
          page: 'grids',
          label: 'Оформление',
          icon: Palette,
          keyIdx: 5,
          title: 'Оформление: сетки героев, конфиги аккаунтов, фон и шрифт игры, VPK (Ctrl+5)',
        },
        {
          page: 'settings',
          label: 'Настройки',
          icon: Settings,
          also: ['vision'],
          keyIdx: 6,
          dot: !!update,
          title: update ? `Настройки (Ctrl+6) · доступна версия ${update}` : 'Настройки (Ctrl+6)',
        },
      ];

  return (
    <Glass as="aside" className={`sidenav sidenav--${side} ${compact ? 'sidenav--rail' : ''}`} refracting aria-label="Навигация">
      {showWinBtns && (
        <div className="sidenav__winbar" data-tauri-drag-region>
          <WindowButtons />
        </div>
      )}
      {!floating && <div className="sidenav__brand" data-tauri-drag-region>
        {logo ? (
          <img className="brand-logo brand-logo--img" src={logo} alt="" draggable={false} data-tauri-drag-region />
        ) : (
          <span className="brand-logo" data-tauri-drag-region>
            <BrandMark />
          </span>
        )}
        {!compact && (
          <span className="sidenav__title" data-tauri-drag-region>
            <b>Dota Drafter</b>
            {health?.patch && <small data-tauri-drag-region>патч {health.patch}</small>}
          </span>
        )}
      </div>}

      <button
        className={`sidenav__search ${compact || floating ? 'is-compact' : ''}`}
        onClick={openSearch}
        title="Поиск: герой, игрок, раздел (Ctrl+K)"
        aria-label="Поиск"
      >
        <Ti icon={Search} />
        {!compact && !floating && (
          <>
            <span>Поиск…</span>
            <kbd>Ctrl K</kbd>
          </>
        )}
      </button>

      <nav className="sidenav__list" aria-label="Разделы">
        {navItems.map(({ page: p, label, icon, also }, i) => {
          const on = page === p || !!also?.includes(page);
          return (
            <button
              key={p}
              className={`sidenav__item ${on ? 'is-active' : ''}`}
              onClick={() => go(p)}
              title={`${label} (Ctrl+${i + 1})`}
              aria-current={on ? 'page' : undefined}
            >
              {on && <motion.span layoutId="side-pill" className="sidenav__pill" transition={{ type: 'spring', stiffness: 380, damping: 34 }} />}
              <span className="sidenav__label">
                <Ti icon={icon} />
                {!compact && <span>{label}</span>}
              </span>
            </button>
          );
        })}

        {extraItems.length > 0 && <div className="sidenav__sep" />}

        {extraItems.map(({ page: p, label, icon, also, dot, title }) => {
          const on = page === p || !!also?.includes(page);
          return (
            <button
              key={p}
              className={`sidenav__item ${on ? 'is-active' : ''}`}
              onClick={() => go(p)}
              title={title}
              aria-current={on ? 'page' : undefined}
            >
              {on && <motion.span layoutId="side-pill" className="sidenav__pill" transition={{ type: 'spring', stiffness: 380, damping: 34 }} />}
              <span className="sidenav__label">
                <Ti icon={icon} />
                {!compact && <span>{label}</span>}
                {dot && <span className="sidenav__dot" />}
              </span>
            </button>
          );
        })}
      </nav>

      {!floating && <div className={`sidenav__foot ${compact ? 'sidenav__foot--rail' : ''}`}>
        {!compact && <span className="sidenav__foot-label">Моя позиция</span>}
        <PositionPicker vertical={compact} />
      </div>}
    </Glass>
  );
}

/** Compact draggable top strip paired with sidebar/rail layouts. */
function HistoryButtons() {
  const canBack = useUi((s) => s.canBack);
  const canForward = useUi((s) => s.canForward);
  const goBack = useUi((s) => s.goBack);
  const goForward = useUi((s) => s.goForward);
  return (
    <div className="history-buttons" role="group" aria-label="История переходов">
      <button className="round-btn glass glass--pill" title="Назад (Alt+←)" aria-label="Назад" disabled={!canBack} onClick={goBack}><Ti icon={ArrowLeft} /></button>
      <button className="round-btn glass glass--pill" title="Вперёд (Alt+→)" aria-label="Вперёд" disabled={!canForward} onClick={goForward}><Ti icon={ArrowRight} /></button>
    </div>
  );
}

export function SlimTopBar({ showPos, hideWinBtns }: { showPos?: boolean; hideWinBtns?: boolean }) {
  const page = useUi((s) => s.page);
  const health = useHealth().data;
  return (
    <header className="slimbar" data-tauri-drag-region>
      <div className="slimbar__left" data-tauri-drag-region>
        <HistoryButtons />
        <span className="slimbar__crumb" data-tauri-drag-region>
          {PAGE_TITLES[page] ?? 'Dota Drafter'}
        </span>
        {health?.patch && <span className="slimbar__patch" data-tauri-drag-region>патч {health.patch}</span>}
      </div>
      <div className="slimbar__right" data-tauri-drag-region>
        {showPos && <PositionPicker />}
        {!hideWinBtns && <WindowButtons />}
      </div>
    </header>
  );
}

export function TitleBar() {
  const health = useHealth().data;
  const win = isTauri() ? getCurrentWindow() : null;
  const logo = useLogoUrl();
  const page = useUi((s) => s.page);
  const go = useUi((s) => s.go);
  const update = useUpdate((s) => (s.check?.newer ? s.check.latest : null));
  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar__brand" data-tauri-drag-region>
        <HistoryButtons />
        {logo ? (
          <img className="brand-logo brand-logo--img" src={logo} alt="" draggable={false} data-tauri-drag-region />
        ) : (
          <span className="brand-logo" data-tauri-drag-region>
            <BrandMark />
          </span>
        )}
        <span className="topbar__title" data-tauri-drag-region>
          Dota Drafter
          {health?.patch && <small data-tauri-drag-region>патч {health.patch}</small>}
        </span>
      </div>

      <nav className="tabs glass" aria-label="Разделы">
        {(DEMO ? NAV.filter((n) => DEMO_PAGES.includes(n.page)) : NAV).map(({ page: p, label, icon, also }, i) => {
          const on = page === p || !!also?.includes(page);
          return (
            <button
              key={p}
              className={`tabs__item ${on ? 'is-active' : ''}`}
              onClick={() => go(p)}
              title={`${label} (Ctrl+${i + 1})`}
              aria-current={on ? 'page' : undefined}
            >
              {on && <motion.span layoutId="tab-pill" className="tabs__pill" transition={{ type: 'spring', stiffness: 380, damping: 34 }} />}
              <span className="tabs__label">
                <Ti icon={icon} />
                {label}
              </span>
            </button>
          );
        })}
      </nav>

      <div className="topbar__right" data-tauri-drag-region>
        <button className="round-btn glass" onClick={openSearch} title="Поиск: герой, игрок, раздел (Ctrl+K)" aria-label="Поиск">
          <Ti icon={Search} />
        </button>
        <PositionPicker />
        {!DEMO && <button
          className={`round-btn glass ${page === 'grids' ? 'is-active' : ''}`}
          onClick={() => go('grids')}
          title="Оформление: сетки героев, конфиги аккаунтов, фон и шрифт игры, VPK (Ctrl+5)"
          aria-label="Оформление"
        >
          <Ti icon={Palette} />
        </button>}
        {!DEMO && <button
          className={`round-btn glass ${page === 'settings' || page === 'vision' ? 'is-active' : ''}`}
          onClick={() => go('settings')}
          title={update ? `Настройки (Ctrl+6) · доступна версия ${update}` : 'Настройки (Ctrl+6)'}
          aria-label="Настройки"
        >
          <IconSettings />
          {update && <span className="round-btn__dot" />}
        </button>}
        {win && (
          <div className="winbtns">
            <button className="winbtn" aria-label="Свернуть" onClick={() => win.minimize()}>
              <IconMin />
            </button>
            <button className="winbtn" aria-label="Развернуть" onClick={() => win.toggleMaximize()}>
              <IconMax />
            </button>
            <button className="winbtn winbtn--close" aria-label="Закрыть" onClick={() => win.close()}>
              <IconClose />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

/** My position for the draft and its suggestions: round buttons with Dota's position icons. */
function PositionPicker({ vertical }: { vertical?: boolean }) {
  const [pos, setPos] = useMyPos();
  return (
    <div className={`posnav glass ${vertical ? 'posnav--vertical' : ''}`} role="radiogroup" aria-label="Моя позиция">
      {[1, 2, 3, 4, 5].map((p) => (
        <button
          key={p}
          role="radio"
          aria-checked={p === pos}
          className={`posnav__btn ${p === pos ? 'is-on' : ''}`}
          onClick={() => setPos(p)}
          title={`Моя позиция: ${p} · ${POS_ROLE[p]} (одна на драфт, билды и героев)`}
          aria-label={`Позиция ${p} · ${POS_ROLE[p]}`}
        >
          {p === pos && <motion.span layoutId="pos-pill" className="posnav__pill" transition={{ type: 'spring', stiffness: 380, damping: 34 }} />}
          <span>
            <RoleIcon pos={p} size={vertical ? 17 : 20} />
          </span>
        </button>
      ))}
    </div>
  );
}

/** The built-in logo: crossed blades on a glass lens over a Radiant-to-Dire glow (the app icon,
 * app/design/app-icon.svg; public/brand.svg is the same file). */
export function BrandMark() {
  return <img className="brand-mark" src={`${import.meta.env.BASE_URL}brand.svg`} alt="" draggable={false} data-tauri-drag-region />;
}

/** Built-in wallpapers (slate, graphite, light, dark, night); `luma` is how bright each one is (for the glass veil). */
export const PRESETS: { id: string; name: string; css: string; luma: number }[] = [
  {
    id: 'slate',
    name: 'Сланец',
    css: 'linear-gradient(180deg, #12161c 0%, #0c0f13 55%, #0a0c10 100%)',
    luma: 0.03,
  },
  {
    id: 'graphite',
    name: 'Графит',
    css: 'radial-gradient(70% 70% at 30% 20%, #3a3d46 0%, transparent 60%), radial-gradient(60% 60% at 80% 90%, #22252c 0%, transparent 70%), #121316',
    luma: 0.04,
  },
  {
    id: 'light',
    name: 'Светлый',
    css: 'radial-gradient(60% 55% at 15% 10%, rgba(255, 255, 255, 0.95) 0%, transparent 70%), radial-gradient(55% 60% at 90% 95%, rgba(196, 204, 222, 0.7) 0%, transparent 70%), linear-gradient(160deg, #f4f5f8 0%, #e3e6ed 100%)',
    luma: 0.9,
  },
  {
    id: 'dark',
    name: 'Тёмный',
    css: 'radial-gradient(60% 55% at 15% 10%, rgba(255, 255, 255, 0.05) 0%, transparent 70%), radial-gradient(55% 60% at 90% 95%, rgba(80, 90, 120, 0.12) 0%, transparent 70%), linear-gradient(160deg, #111216 0%, #08090b 100%)',
    luma: 0.03,
  },
  {
    id: 'night',
    name: 'Ночь',
    css: 'radial-gradient(60% 70% at 20% 20%, #2b2f8f 0%, transparent 60%), radial-gradient(70% 70% at 85% 80%, #5a1f7a 0%, transparent 65%), #0a0b16',
    luma: 0.05,
  },
];
/** What a fresh install (and a wallpaper that is no longer offered) shows. */
export const DEFAULT_PRESET = 'slate';
const GRAPHITE = PRESETS.find((p) => p.id === 'graphite')!.css;

export const heroArt = (key: string) =>
  `https://cdn.cloudflare.steamstatic.com/apps/dota2/videos/dota_react/heroes/renders/${key}.png`;

/** The user's own wallpaper file: object URL, whether it is a video, and its brightness. */
function useWallFile(bg: Background) {
  const [file, setFile] = useState<{ url: string; video: boolean; luma: number | null } | null>(null);
  useEffect(() => {
    if (bg.kind !== 'file') {
      setFile(null);
      return;
    }
    let url: string | null = null;
    let alive = true;
    loadBackgroundFile().then(async (blob) => {
      if (!blob || !alive) return;
      url = URL.createObjectURL(blob);
      const video = blob.type.startsWith('video/');
      setFile({ url, video, luma: null });
      const luma = await lumaOfBlob(blob);
      if (alive) setFile({ url, video, luma });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bg]);
  return file;
}

/** Brightness of a hero render (null while unknown or when the CDN refuses to be read). */
function useHeroLuma(bg: Background): number | null {
  const [luma, setLuma] = useState<number | null>(null);
  useEffect(() => {
    setLuma(null);
    if (bg.kind !== 'hero') return;
    let alive = true;
    lumaOfUrl(heroArt(bg.key)).then((l) => alive && setLuma(l));
    return () => {
      alive = false;
    };
  }, [bg]);
  return luma;
}

/** Heavy background work stops: performance mode, a running match, or the window is hidden. */
export function useCalmBackground(): boolean {
  const perf = useUi((s) => s.performance);
  const phase = useDraft((s) => s.phase);
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return perf || phase === 'game' || hidden;
}

/**
 * The blurred wallpaper under the glass panels, made once (lib/glassBackdrop.ts): a gradient as it
 * is, a picture blurred on a small canvas, a video re-blurred twice a second (paused while calm).
 * Refraction samples the same picture through the viewport-aligned lens.
 */
function useGlassPicture(bg: Background, presetCss: string | null, file: { url: string; video: boolean } | null, video: React.RefObject<HTMLVideoElement | null>, calm: boolean) {
  const bgPos = useUi((s) => s.bgPos);
  const material = useUi((s) => s.material);
  const refraction = useUi((s) => s.refraction);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const on = () => {
      clearTimeout(t);
      t = setTimeout(() => setView({ w: window.innerWidth, h: window.innerHeight }), 300);
    };
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  useEffect(() => {
    // Retain a seam-free layer while media loads or if canvas sampling fails.
    const fallback = refraction ? GRAPHITE : null;
    if (presetCss) return setGlassPicture(presetCss);
    const url = bg.kind === 'hero' ? heroArt(bg.key) : file?.url;
    if (refraction || !url) setGlassPicture(fallback);
    if (!url) return;
    let alive = true;
    const m = material as Material;
    if (file?.video) {
      const tick = () => {
        const v = video.current;
        if (!alive || !v || !v.videoWidth) return;
        const d = blurPicture(v, v.videoWidth, v.videoHeight, view, bgPos, m);
        setGlassPicture(d ? `url("${d}")` : fallback, !!d);
      };
      const v = video.current;
      v?.addEventListener('loadeddata', tick);
      tick();
      const timer = calm ? undefined : setInterval(tick, 500);
      return () => {
        alive = false;
        v?.removeEventListener('loadeddata', tick);
        clearInterval(timer);
      };
    }
    void loadPicture(url).then((img) => {
      if (!alive) return;
      const d = img ? blurPicture(img, img.naturalWidth, img.naturalHeight, view, bgPos, m) : null;
      setGlassPicture(d ? `url("${d}")` : fallback, !!d); // null: the live blur stays (the picture can't be read)
    });
    return () => {
      alive = false;
    };
  }, [material, refraction, presetCss, bg, file?.url, file?.video, video, view, bgPos, calm]);
}

export function Wallpaper() {
  const bg = useUi((s) => s.background);
  const bgBlur = useUi((s) => s.bgBlur);
  const bgDim = useUi((s) => s.bgDim);
  const bgPos = useUi((s) => s.bgPos);
  const theme = useUi((s) => s.theme);
  const dark = useResolvedTheme(theme) === 'dark';
  const calm = useCalmBackground();
  const file = useWallFile(bg);
  const heroLuma = useHeroLuma(bg);
  const video = useRef<HTMLVideoElement>(null);
  const pos = `${bgPos.x}% ${bgPos.y}%`;
  const blur = calm ? 0 : bgBlur;

  const fallback = PRESETS.find((x) => x.id === DEFAULT_PRESET) ?? PRESETS[0]!;
  let css = fallback.css;
  let luma: number | null = fallback.luma;
  if (bg.kind === 'preset') {
    const p = PRESETS.find((x) => x.id === bg.id) ?? PRESETS.find((x) => x.id === DEFAULT_PRESET) ?? PRESETS[0]!;
    css = p.css;
    luma = p.luma;
  } else if (bg.kind === 'hero') {
    css = `url("${heroArt(bg.key)}") ${pos} / cover no-repeat, ${GRAPHITE}`;
    luma = heroLuma ?? 0.2; // renders are mostly dark; until measured, a careful guess
  } else if (file && !file.video) {
    css = `url("${file.url}") ${pos} / cover no-repeat, #111`;
    luma = file.luma ?? 0.3;
  } else if (file?.video) {
    css = '#0b0b10';
    luma = file.luma ?? 0.3;
  }

  useGlassPicture(bg, bg.kind === 'preset' ? css : null, file, video, calm);
  useEffect(() => {
    document.documentElement.style.setProperty('--wall-dim', String(bgDim));
  }, [bgDim]);

  // glass veil from the wallpaper's brightness: only the dark theme has white text on the glass
  useEffect(() => {
    // dark theme: black under white text on bright pictures; light theme: white under dark text on dark ones
    document.documentElement.style.setProperty('--veil', (dark ? veilFor(luma ?? 0.3, bgDim) : lightVeilFor(luma ?? 0.3, bgDim)).toFixed(3));
  }, [luma, bgDim, dark]);

  // a video background stops in performance mode and during a match (first frame stays)
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (calm) v.pause();
    else void v.play().catch(() => undefined);
  }, [calm, file?.url]);

  const style = { filter: blur ? `blur(${blur}px)` : undefined, transform: blur ? 'scale(1.06)' : undefined };
  return (
    <div className="wallpaper" aria-hidden>
      {file?.video ? (
        <video
          ref={video}
          className="wallpaper__image wallpaper__video"
          src={file.url}
          style={{ ...style, objectPosition: pos }}
          autoPlay={!calm}
          loop
          muted
          playsInline
        />
      ) : (
        <div className="wallpaper__image" style={{ ...style, background: css }} />
      )}
      <div className="wallpaper__dim" style={{ background: `rgba(0,0,0,${bgDim})` }} />
    </div>
  );
}

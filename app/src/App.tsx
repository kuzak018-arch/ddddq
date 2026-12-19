import { useEffect, useRef, useState } from 'react';

import { api } from './api/client';
import { useSettingsFromOtherWindow } from './api/hooks';
import { useAfterMatch } from './lib/afterMatch';
import { SideNav, SlimTopBar, TitleBar, useCalmBackground, Wallpaper } from './components/Chrome';
import { CommandPalette } from './components/CommandPalette';
import { Effects } from './components/Effects';
import { Panel } from './components/Glass';
import { Onboarding } from './components/Onboarding';
import { BuildsPage } from './pages/BuildsPage';
import { DraftPage } from './pages/DraftPage';
import { GridsPage } from './pages/GridsPage';
import { HeroPage } from './pages/HeroPage';
import { MetaPage } from './pages/MetaPage';
import { PatchesPage } from './pages/PatchesPage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { TopGamesPage } from './pages/TopGamesPage';
import { VisionPage } from './pages/VisionPage';
import { useAppIcon } from './lib/appIcon';
import { applyAccent } from './lib/accent';
import { useCalmMotion } from './lib/useCalmMotion';
import { LEAVE_MS, slideDir } from './lib/pageAnim';
import { boardSound, play } from './lib/sounds';
import { useResolvedTheme } from './lib/theme';
import { useCloseToTray } from './lib/tray';
import { useAutoUpdates } from './lib/updates';
import { PatchBanner } from './components/PatchBanner';
import { DemoBanner } from './components/DemoBanner';
import { DEMO, DEMO_PAGES } from './demo/api';
import { applyHotkeys, showOverlay } from './lib/overlay';
import { useDraft } from './state/draft';
import { startSync } from './state/sync';
import { useUi, type Page } from './state/ui';

const PAGES: Record<Page, () => React.JSX.Element> = {
  draft: DraftPage,
  meta: MetaPage,
  hero: HeroPage,
  builds: BuildsPage,
  top: TopGamesPage,
  patches: PatchesPage,
  grids: GridsPage,
  profile: ProfilePage,
  settings: SettingsPage,
  vision: VisionPage,
};
/** Ctrl+1…6: the four tabs, «Оформление», the settings */
const ORDER: Page[] = ['draft', 'hero', 'meta', 'profile', 'grids', 'settings'];

function useAppearance() {
  const theme = useUi((s) => s.theme);
  const accent = useUi((s) => s.accent);
  const refraction = useUi((s) => s.refraction);
  const tilt = useUi((s) => s.tilt);
  const material = useUi((s) => s.material);
  const layout = useUi((s) => s.layout);
  const calm = useCalmBackground(); // performance mode or a running match: no blur, no animations
  const shown = useResolvedTheme(theme);
  useEffect(() => {
    document.documentElement.dataset.theme = shown;
    applyAccent(accent, shown === 'light');
  }, [shown, accent]);
  useEffect(() => {
    document.documentElement.classList.toggle('perf', calm);
    document.documentElement.classList.toggle('has-refraction', refraction && !calm);
    document.documentElement.classList.toggle('no-tilt', !tilt);
    document.documentElement.dataset.material = material;
    document.documentElement.dataset.layout = layout;
  }, [calm, refraction, tilt, material, layout]);
}

/**
 * Page switch: the page being left stays mounted for a moment as a layer under the new one while
 * its panels animate out, and the new page's panels animate in over it (the chosen animation,
 * lib/pageAnim.ts and the CSS under .page--in / .page--out). Both stay the same React elements
 * (keyed by page), so nothing remounts or refetches mid-animation.
 */
function usePageStack(page: Page, calm: boolean) {
  const anim = useUi((s) => s.pageAnim);
  const [stack, setStack] = useState<{ cur: Page; prev: Page | null; dir: 'fwd' | 'back' }>({ cur: page, prev: null, dir: 'fwd' });
  if (stack.cur !== page) setStack({ cur: page, prev: calm || anim === 'none' ? null : stack.cur, dir: slideDir(stack.cur, page) });
  useEffect(() => {
    if (!stack.prev) return;
    const t = setTimeout(() => setStack((s) => ({ ...s, prev: null })), LEAVE_MS[anim]);
    return () => clearTimeout(t);
  }, [stack, anim]);
  return stack;
}

/** Sounds of the main window: a hero on the board, a ban, a removal, a tick on tab change. */
function useSounds(page: Page) {
  useEffect(
    () =>
      useDraft.subscribe((next, prev) => {
        const s = useUi.getState().sounds;
        const name = s.on ? boardSound(prev, next) : null;
        if (name) play(name, s.volume);
      }),
    [],
  );
  const first = useRef(true);
  useEffect(() => {
    const s = useUi.getState().sounds;
    if (!first.current && s.on && s.tabs) play('tab', s.volume);
    first.current = false;
  }, [page]);
}

/** Keep Discord Rich Presence synced with the active section, viewed hero, and draft board. */
function useDiscordPresence(ready: boolean) {
  const page = useUi((s) => s.page);
  const heroPageId = useUi((s) => s.heroPageId);
  const pos = useDraft((s) => s.pos);
  const myHero = useDraft((s) => s.myHero);
  const alliesKey = useDraft((s) => s.allies.filter(Boolean).join(','));
  const enemiesKey = useDraft((s) => s.enemies.filter(Boolean).join(','));
  const bansKey = useDraft((s) => s.bans.filter(Boolean).join(','));

  useEffect(() => {
    if (!ready || DEMO) return;
    const t = setTimeout(() => {
      void api('/discord-rpc/activity', {
        method: 'POST',
        body: { page, hero_id: heroPageId },
      }).catch(() => {});
    }, 550);
    return () => clearTimeout(t);
  }, [ready, page, heroPageId, pos, myHero, alliesKey, enemiesKey, bansKey]);
}

export default function App() {
  const page = useUi((s) => s.page);
  const calm = useCalmMotion();
  const stack = usePageStack(page, calm);
  const go = useUi((s) => s.go);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useAppearance();
  useAppIcon();
  useSettingsFromOtherWindow();
  useAfterMatch();
  useSounds(page);
  useDiscordPresence(ready);
  useEffect(() => {
    document.documentElement.classList.toggle('page-settings', page === 'settings');
  }, [page]);
  useCloseToTray();
  useAutoUpdates();
  // the demo site has the draft, the meta and the heroes only
  useEffect(() => {
    if (DEMO && !DEMO_PAGES.includes(page)) go('draft');
  }, [page, go]);

  useEffect(() => {
    return startSync(() => setReady(true), (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (!e.repeat) (e.key === 'ArrowLeft' ? useUi.getState().goBack : useUi.getState().goForward)();
        return;
      }
      const m = /^Digit([1-6])$/.exec(e.code);
      if (e.ctrlKey && m) {
        e.preventDefault();
        go(ORDER[Number(m[1]) - 1]!);
      }
    };
    let released: number | null = null;
    const onPress = () => { released = null; };
    const onSide = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === 'auxclick' && released === e.button) {
        released = null;
        return;
      }
      released = e.type === 'mouseup' ? e.button : null;
      (e.button === 3 ? useUi.getState().goBack : useUi.getState().goForward)();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPress, true);
    window.addEventListener('mouseup', onSide, true);
    window.addEventListener('auxclick', onSide, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPress, true);
      window.removeEventListener('mouseup', onSide, true);
      window.removeEventListener('auxclick', onSide, true);
    };
  }, [go]);

  // global hotkeys live in Rust; the main window (re)registers them from the saved settings
  const toggle = useUi((s) => s.overlay.toggle);
  const interact = useUi((s) => s.overlay.interact);
  useEffect(() => {
    void applyHotkeys(toggle, interact);
  }, [toggle, interact]);

  // GSI: hero selection started -> bring up the overlay (once per transition, the user can hide it)
  const phase = useDraft((s) => s.phase);
  const prevPhase = useRef(phase);
  useEffect(() => {
    if (prevPhase.current !== 'draft' && phase === 'draft') {
      const ui = useUi.getState();
      if (ui.sounds.on) play('start', ui.sounds.volume);
      if (ui.overlay.autoShow) void showOverlay(true);
    }
    prevPhase.current = phase;
  }, [phase]);

  const pages = stack.prev ? [stack.prev, stack.cur] : [stack.cur];
  const anim = useUi((s) => s.pageAnim);
  const layout = useUi((s) => s.layout);
  const mainBody = (
    <>
      {ready && <CommandPalette />}
      {DEMO && <DemoBanner />}
      {ready && !DEMO && <PatchBanner />}
      <div className="app__body">
        <main className="app__main" data-anim={anim} data-dir={stack.dir}>
          {!ready ? (
            <Panel className="boot" refracting>
              {error ? (
                <>
                  <h2>Бэкенд не отвечает</h2>
                  <p className="muted">{error}</p>
                  <p className="hint">Лог: data/api.log. Проверь, что создан .venv и установлены зависимости.</p>
                </>
              ) : (
                <>
                  <div className="spinner" />
                  <h2>Запускаю бэкенд…</h2>
                  <p className="muted">Загружаю модель и данные, это несколько секунд.</p>
                </>
              )}
            </Panel>
          ) : (
            // No opacity/filter on the page wrapper: in Chromium that turns it into a "backdrop root"
            // and every glass panel inside loses the wallpaper blur for the whole transition.
            // The panels fade themselves (CSS: .page--in / .page--out).
            pages.map((p) => {
              const Page = PAGES[p];
              const leaving = p !== stack.cur;
              return (
                <div key={p} className={`page ${leaving ? 'page--out' : 'page--in'}`} inert={leaving} aria-hidden={leaving || undefined}>
                  <Page />
                </div>
              );
            })
          )}
        </main>
      </div>
    </>
  );

  return (
    <>
      <Wallpaper />
      {ready && !DEMO && <Onboarding />}
      <div className={`app app--${layout}`}>
        {layout === 'top' ? (
          <>
            <TitleBar />
            {mainBody}
          </>
        ) : layout === 'floating' ? (
          <>
            <SlimTopBar showPos />
            {mainBody}
            <SideNav side="left" floating />
          </>
        ) : layout === 'right' ? (
          <>
            <div className="app__col">
              <SlimTopBar hideWinBtns />
              {mainBody}
            </div>
            <SideNav side="right" showWinBtns />
          </>
        ) : (
          <>
            <SideNav side="left" compact={layout === 'compact'} />
            <div className="app__col">
              <SlimTopBar />
              {mainBody}
            </div>
          </>
        )}
      </div>
      {/* over the panels, not under them: under the glass the effect only showed in the gaps */}
      <Effects />
    </>
  );
}

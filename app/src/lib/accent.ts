/**
 * App-wide customizable accent color for Dota Drafter (main window, overlay, and all 7 HUD widgets).
 * Applies `--accent`, `--accent-soft`, `--accent-rim`, `--accent-glow`, `--accent-ink`, and `--focus`
 * directly to `document.documentElement` with automatic light-theme contrast protection.
 */

export const DEFAULT_ACCENT = '#4c8dff';

export interface AccentPreset {
  id: string;
  name: string;
  hex: string;
}

export const APP_ACCENTS: AccentPreset[] = [
  { id: 'cobalt', name: 'Синий', hex: '#4c8dff' },
  { id: 'gold', name: 'Золото', hex: '#e8be56' },
  { id: 'radiant', name: 'Изумруд', hex: '#4ee69a' },
  { id: 'dire', name: 'Багрянец', hex: '#ff6b60' },
  { id: 'void', name: 'Фиолетовый', hex: '#a975ff' },
  { id: 'aether', name: 'Бирюза', hex: '#38d9d9' },
  { id: 'neon', name: 'Розовый', hex: '#ff6fb5' },
  { id: 'ice', name: 'Серебро', hex: '#dbe4f5' },
];

const HEX_RE = /^#([0-9a-f]{6})$/i;

export function normalizeHex(raw: string | undefined | null): string {
  if (!raw) return DEFAULT_ACCENT;
  const s = raw.trim();
  if (HEX_RE.test(s)) return s.toLowerCase();
  if (/^#([0-9a-f]{3})$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return DEFAULT_ACCENT;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = normalizeHex(hex);
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export interface AccentTokens {
  accent: string;
  soft: string;
  rim: string;
  glow: string;
  ink: string;
  focus: string;
}

/** Compute readable accent CSS variable values for either Dark or Light theme. */
export function computeAccentTokens(rawHex: string | undefined | null, light: boolean): AccentTokens {
  let [r, g, b] = hexToRgb(normalizeHex(rawHex));
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  // On Light Theme, gently deepen bright/pastel colors so badges, sliders, and text stay legible.
  if (light && lum > 0.56) {
    const k = lum > 0.78 ? 0.52 : 0.72;
    r = r * k + 18 * (1 - k);
    g = g * k + 26 * (1 - k);
    b = b * k + 42 * (1 - k);
  }
  const finalLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const accent = rgbToHex(r, g, b);
  const ri = Math.round(r);
  const gi = Math.round(g);
  const bi = Math.round(b);
  return {
    accent,
    soft: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.13 : 0.15})`,
    rim: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.36 : 0.4})`,
    glow: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.24 : 0.38})`,
    ink: finalLum >= 0.58 ? '#10131c' : '#ffffff',
    focus: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.65 : 0.82})`,
  };
}

/** Apply the user's accent color tokens to the current window root element. */
export function applyAccent(rawHex: string | undefined | null, light: boolean): void {
  if (typeof document === 'undefined') return;
  const t = computeAccentTokens(rawHex, light);
  const s = document.documentElement.style;
  s.setProperty('--accent', t.accent);
  s.setProperty('--accent-soft', t.soft);
  s.setProperty('--accent-rim', t.rim);
  s.setProperty('--accent-glow', t.glow);
  s.setProperty('--accent-ink', t.ink);
  s.setProperty('--focus', t.focus);
}

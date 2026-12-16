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
  if (typeof raw !== 'string' || !raw) return DEFAULT_ACCENT;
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

// Relative luminance in linear sRGB. Compare the *rounded* color that CSS will paint.
function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(c => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Keep the chosen hue wherever possible. Only mix toward white/black until text on the
// reference panel and the contrasting ink on a solid button both meet 4.5:1.
export function computeAccentTokens(rawHex: string | undefined | null, light: boolean): AccentTokens {
  const [r, g, b] = hexToRgb(rawHex ?? DEFAULT_ACCENT);
  const target = light ? 0 : 255;
  const panel = luminance(light ? '#eef0f4' : '#202634') + 0.05;
  const mix = (k: number) => rgbToHex(r + (target - r) * k, g + (target - g) * k, b + (target - b) * k);
  const readable = (hex: string) => {
    const value = luminance(hex) + 0.05;
    return (light ? panel / value : value / panel) >= 4.5;
  };
  let accent = mix(0);
  if (!readable(accent)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (readable(mix(mid))) hi = mid;
      else lo = mid;
    }
    accent = mix(hi);
  }
  const [ri, gi, bi] = hexToRgb(accent);
  return {
    accent,
    soft: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.13 : 0.15})`,
    rim: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.36 : 0.4})`,
    glow: `rgba(${ri}, ${gi}, ${bi}, ${light ? 0.24 : 0.38})`,
    ink: light ? '#ffffff' : '#10131c',
    focus: accent,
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

/**
 * Grid art: a picture of symbols, one empty category per line. A bitmap of cells (a symbol or
 * nothing in each) is turned into lines of symbols and spaces with dota.ts `typesetRow`, so every
 * symbol stands where its cell is, as close as the game's glyph widths allow.
 *
 * Only Radiance's own glyphs are offered: their widths in the game are known. Others are drawn by
 * a fallback font of unknown width, block elements and Braille are not drawn at all.
 */
import { advances, typesetRow } from './dota.ts';

export interface Cells {
  cols: number;
  rows: number;
  /** cols × rows symbols, '' or ' ' for an empty cell. */
  data: string[];
}

export interface Ramp {
  id: string;
  label: string;
  /** From light to dark; the first one is nothing. */
  chars: string;
}

export const RAMPS: Ramp[] = [
  { id: 'detailed', label: 'Детальный', chars: " .'·,:;-~=+*†‡?8$%∞BWM@" },
  { id: 'dense', label: 'Плотный', chars: " .,:;-+=*†‡%∞8@" },
  { id: 'signs', label: 'Знаки', chars: ' .:-=+*%8@' },
  { id: 'letters', label: 'Буквы', chars: ' .:IVXЖШ' },
  { id: 'dots', label: 'Точки', chars: ' .' },
  { id: 'solid', label: 'Сплошной', chars: ' @' },
];

/**
 * Symbols a text art can be drawn with (all Radiance glyphs, dense first). No #: a name starting
 * with it is a localisation key in Dota, and an art line may start with any of its symbols.
 */
export const FILL_GLYPHS = ['@', 'Ж', 'Ш', 'W', 'M', '%', '8', 'O', '*', '+', 'X', '=', '•', '.'];

/** The game's advance of one glyph standing alone: a cell narrower than it makes glyphs touch. */
export const glyphAdvance = (ch: string) => advances(ch)[0] ?? 0;

/** Lines of the art: each line's category x offset (from the art's corner) and name. */
export function cellsToRows(cells: Cells, pitch: number): { dx: number; text: string }[] {
  const out: { dx: number; text: string }[] = [];
  for (let r = 0; r < cells.rows; r++) {
    const glyphs = [];
    for (let c = 0; c < cells.cols; c++) {
      const ch = cells.data[r * cells.cols + c];
      if (ch && ch !== ' ') glyphs.push({ ch, x: c * pitch });
    }
    const row = typesetRow(glyphs);
    out.push({ dx: row.x, text: row.text });
  }
  // empty lines at the end carry nothing
  while (out.length && !out[out.length - 1].text.trim()) out.pop();
  return out;
}

/**
 * Symbols are light on Dota's dark grid, so they should stand for the subject: the light parts of
 * a picture on a dark background, the dark parts of one on a light background (told by its border).
 * Tones in: 0 = white … 1 = black. Returns true when the light parts are to be drawn.
 */
export function drawLight(tones: ArrayLike<number>, cols: number, rows: number): boolean {
  let sum = 0;
  let n = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (r === 0 || c === 0 || r === rows - 1 || c === cols - 1) {
        sum += tones[r * cols + c];
        n++;
      }
  return n > 0 && sum / n > 0.5;
}

export interface ToneOptions {
  /** 1 = as is; 2 = twice the contrast. */
  contrast: number;
  /** -1..1 added to the tone. */
  brightness: number;
  /** Draw the light parts with symbols instead of the dark ones. */
  invert: boolean;
  ramp: string;
  /** Unsharp mask + Sobel edge enhancement (0 = off, 0.7..1.4 = crisp details). */
  sharpness?: number;
  /** Floyd-Steinberg error-diffusion dithering for smooth halftone transitions. */
  dither?: boolean;
  /** Background cutoff (0..0.45): values below this become empty spaces. */
  cutoff?: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Tones (0 = white … 1 = black per cell) → symbols of the ramp. Levels are stretched first (1st
 * to 99th percentile), optionally sharpened with unsharp mask + edge boost, background-clipped,
 * and quantized with Floyd-Steinberg dithering for crisp, detailed grid art.
 */
export function toneCells(tones: Float32Array | number[], cols: number, rows: number, o: ToneOptions): Cells {
  const len = cols * rows;
  const sorted = Array.from(tones).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.01)] ?? 0;
  const hi = sorted[Math.ceil(sorted.length * 0.99) - 1] ?? 1;
  const span = hi - lo > 1e-6 ? hi - lo : 1;

  const vals = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let v = (tones[i] - lo) / span;
    if (o.invert) v = 1 - v;
    v = (v - 0.5) * o.contrast + 0.5 + o.brightness;
    vals[i] = clamp01(v);
  }

  // Unsharp mask + gentle local contrast on edges so eyes, contours, and fine lines stay crisp.
  const sharp = Math.max(0, Math.min(2.5, o.sharpness ?? 0));
  if (sharp > 0.01 && cols >= 3 && rows >= 3) {
    const out = new Float32Array(len);
    for (let r = 0; r < rows; r++) {
      const r0 = r > 0 ? r - 1 : 0;
      const r2 = r + 1 < rows ? r + 1 : rows - 1;
      for (let c = 0; c < cols; c++) {
        const c0 = c > 0 ? c - 1 : 0;
        const c2 = c + 1 < cols ? c + 1 : cols - 1;
        const idx = r * cols + c;
        const v = vals[idx];
        // Gaussian 3x3 blur kernel [1 2 1; 2 4 2; 1 2 1] / 16
        const blur =
          (vals[r0 * cols + c0] + 2 * vals[r0 * cols + c] + vals[r0 * cols + c2] +
            2 * vals[r * cols + c0] + 4 * v + 2 * vals[r * cols + c2] +
            vals[r2 * cols + c0] + 2 * vals[r2 * cols + c] + vals[r2 * cols + c2]) / 16;
        // Sobel gradient magnitude for subtle contour emphasis
        const gx =
          -vals[r0 * cols + c0] + vals[r0 * cols + c2] -
          2 * vals[r * cols + c0] + 2 * vals[r * cols + c2] -
          vals[r2 * cols + c0] + vals[r2 * cols + c2];
        const gy =
          -vals[r0 * cols + c0] - 2 * vals[r0 * cols + c] - vals[r0 * cols + c2] +
          vals[r2 * cols + c0] + 2 * vals[r2 * cols + c] + vals[r2 * cols + c2];
        const edge = Math.min(0.25, Math.hypot(gx, gy) * 0.08 * sharp);
        const detail = v + sharp * 1.15 * (v - blur);
        // Push dark edges slightly darker or bright edges slightly brighter following detail sign
        out[idx] = clamp01(detail + (v >= blur ? edge : -edge * 0.5));
      }
    }
    vals.set(out);
  }

  const cutoff = Math.max(0, Math.min(0.6, o.cutoff ?? 0));
  const masked = new Uint8Array(len);
  if (cutoff > 0.001) {
    const denom = Math.max(0.05, 1 - cutoff);
    for (let i = 0; i < len; i++) {
      if (vals[i] < cutoff) {
        vals[i] = 0;
        masked[i] = 1;
      } else {
        vals[i] = clamp01((vals[i] - cutoff) / denom);
      }
    }
  }

  const n = Math.max(2, o.ramp.length);
  const data = new Array<string>(len);
  if (o.dither) {
    // Floyd-Steinberg error diffusion: smooth midtones without leaking into masked background cells.
    const buf = Float32Array.from(vals);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (masked[i]) {
          data[i] = o.ramp[0];
          continue;
        }
        const v = clamp01(buf[i]);
        const k = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
        data[i] = o.ramp[k];
        const err = (v - k / (n - 1)) * 0.85;
        if (c + 1 < cols && !masked[i + 1]) buf[i + 1] += err * (7 / 16);
        if (r + 1 < rows) {
          const below = i + cols;
          if (c > 0 && !masked[below - 1]) buf[below - 1] += err * (3 / 16);
          if (!masked[below]) buf[below] += err * (5 / 16);
          if (c + 1 < cols && !masked[below + 1]) buf[below + 1] += err * (1 / 16);
        }
      }
    }
  } else {
    for (let i = 0; i < len; i++) {
      if (masked[i]) {
        data[i] = o.ramp[0];
        continue;
      }
      const k = Math.min(n - 1, Math.max(0, Math.floor(vals[i] * n)));
      data[i] = o.ramp[k];
    }
  }
  return { cols, rows, data };
}

/** Glyphs suited for thin contour dot-art (all verified Radiance glyphs). */
export const EDGE_GLYPHS = ['.', '·', '•', ':', "'", '+', '*'];

export interface EdgeOptions {
  /** Relative gradient threshold (0.05..0.60): lower = more fine lines, higher = only strong contours. */
  threshold: number;
  /** Gaussian 3x3 blur passes (0..3) before Sobel to suppress JPEG/texture noise. */
  blur: number;
  /** Glyph used to draw each contour dot (default '.'). */
  glyph: string;
}

/**
 * Canny-style contour extraction: Gaussian blur -> Sobel gradient -> Non-Maximum Suppression
 * (1-dot thin ridges) -> double-threshold hysteresis tracing. Produces clean dotted line-art
 * without solid grey background blobs.
 */
export function edgeCells(tones: Float32Array | number[], cols: number, rows: number, o: EdgeOptions): Cells {
  const len = cols * rows;
  const glyph = o.glyph || '.';
  if (cols < 3 || rows < 3) return { cols, rows, data: new Array<string>(len).fill(' ') };

  let cur = Float32Array.from(tones);
  const passes = Math.max(0, Math.min(4, Math.round(o.blur)));
  for (let p = 0; p < passes; p++) {
    const next = new Float32Array(len);
    for (let r = 0; r < rows; r++) {
      const r0 = r > 0 ? r - 1 : 0;
      const r2 = r + 1 < rows ? r + 1 : rows - 1;
      for (let c = 0; c < cols; c++) {
        const c0 = c > 0 ? c - 1 : 0;
        const c2 = c + 1 < cols ? c + 1 : cols - 1;
        next[r * cols + c] =
          (cur[r0 * cols + c0] + 2 * cur[r0 * cols + c] + cur[r0 * cols + c2] +
            2 * cur[r * cols + c0] + 4 * cur[r * cols + c] + 2 * cur[r * cols + c2] +
            cur[r2 * cols + c0] + 2 * cur[r2 * cols + c] + cur[r2 * cols + c2]) / 16;
      }
    }
    cur = next;
  }

  // Sobel gradient magnitude and quantized direction (0: horiz, 1: 45deg, 2: vert, 3: 135deg)
  const mag = new Float32Array(len);
  const dir = new Uint8Array(len);
  let maxMag = 0;
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const idx = r * cols + c;
      const gx =
        -cur[(r - 1) * cols + (c - 1)] + cur[(r - 1) * cols + (c + 1)] -
        2 * cur[r * cols + (c - 1)] + 2 * cur[r * cols + (c + 1)] -
        cur[(r + 1) * cols + (c - 1)] + cur[(r + 1) * cols + (c + 1)];
      const gy =
        -cur[(r - 1) * cols + (c - 1)] - 2 * cur[(r - 1) * cols + c] - cur[(r - 1) * cols + (c + 1)] +
        cur[(r + 1) * cols + (c - 1)] + 2 * cur[(r + 1) * cols + c] + cur[(r + 1) * cols + (c + 1)];
      const m = Math.hypot(gx, gy);
      mag[idx] = m;
      if (m > maxMag) maxMag = m;
      let deg = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (deg < 0) deg += 180;
      dir[idx] = deg < 22.5 || deg >= 157.5 ? 0 : deg < 67.5 ? 1 : deg < 112.5 ? 2 : 3;
    }
  }
  if (maxMag < 1e-6) return { cols, rows, data: new Array<string>(len).fill(' ') };

  // Non-Maximum Suppression: thin thick gradients into crisp 1-cell contour lines
  const nms = new Float32Array(len);
  const nonZero: number[] = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const idx = r * cols + c;
      const m = mag[idx];
      if (m <= 0) continue;
      const d = dir[idx];
      let a = 0;
      let b = 0;
      if (d === 0) {
        a = mag[idx - 1];
        b = mag[idx + 1];
      } else if (d === 1) {
        a = mag[(r - 1) * cols + (c + 1)];
        b = mag[(r + 1) * cols + (c - 1)];
      } else if (d === 2) {
        a = mag[(r - 1) * cols + c];
        b = mag[(r + 1) * cols + c];
      } else {
        a = mag[(r - 1) * cols + (c - 1)];
        b = mag[(r + 1) * cols + (c + 1)];
      }
      // Strict > on one neighbor breaks ties on symmetric step edges so lines stay strictly 1 dot thin
      if (m >= a && m > b) {
        nms[idx] = m;
        nonZero.push(m);
      }
    }
  }
  if (!nonZero.length) return { cols, rows, data: new Array<string>(len).fill(' ') };

  // Normalize against 98th percentile of ridge magnitudes so photos and line-art behave identically
  nonZero.sort((x, y) => x - y);
  const ref = Math.max(1e-6, nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * 0.98))]);
  const hi = Math.max(0.03, Math.min(0.85, o.threshold)) * ref;
  const lo = hi * 0.42;

  // Hysteresis: 2 = strong edge, 1 = weak candidate
  const state = new Uint8Array(len);
  const stack: number[] = [];
  for (let i = 0; i < len; i++) {
    if (nms[i] >= hi) {
      state[i] = 2;
      stack.push(i);
    } else if (nms[i] >= lo) {
      state[i] = 1;
    }
  }
  while (stack.length) {
    const idx = stack.pop()!;
    const r = (idx / cols) | 0;
    const c = idx - r * cols;
    for (let dr = -1; dr <= 1; dr++) {
      const nr = r + dr;
      if (nr <= 0 || nr >= rows - 1) continue;
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nc = c + dc;
        if (nc <= 0 || nc >= cols - 1) continue;
        const ni = nr * cols + nc;
        if (state[ni] === 1) {
          state[ni] = 2;
          stack.push(ni);
        }
      }
    }
  }

  const data = new Array<string>(len);
  for (let i = 0; i < len; i++) data[i] = state[i] === 2 ? glyph : ' ';
  return { cols, rows, data };
}

/** Turn pasted ready-made multi-line ASCII art into cells, cleaning characters Dota strips. */
export function rawAsciiCells(text: string): Cells {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[<>&\t]/g, ' ').replace(/^#+/, (m) => ' '.repeat(m.length)));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return { cols: 1, rows: 1, data: [' '] };
  const cols = Math.max(1, ...lines.map((l) => Array.from(l).length));
  const rows = lines.length;
  const data: string[] = [];
  for (const line of lines) {
    const chars = Array.from(line);
    for (let c = 0; c < cols; c++) {
      const ch = chars[c] ?? ' ';
      data.push(ch === ' ' || ch === '\u00a0' ? ' ' : ch);
    }
  }
  return { cols, rows, data };
}

/** Art size in units for its cells (the last column's glyph and the last line's letters included). */
export const artSize = (cells: Cells, pitch: number, step: number) => ({
  w: Math.max(0, cells.cols - 1) * pitch + 16,
  h: Math.max(0, cells.rows - 1) * step + 16,
});

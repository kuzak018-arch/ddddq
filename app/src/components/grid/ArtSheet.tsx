/**
 * «Арт из текста» and «Арт из картинки»: settings on the left, the art as the game will draw it on
 * the right; «Поставить на сетку» adds it (or replaces the art being edited).
 */
import { useEffect, useMemo, useState } from 'react';

import { EDGE_GLYPHS, glyphAdvance, FILL_GLYPHS, RAMPS } from '../../lib/grid/art';
import { ART_STEP, fitCols, imageArt, textArt, type ArtResult } from '../../lib/grid/artRender';
import { CANVAS_H, CANVAS_W, LABEL_COLOR, SLOW_CATEGORIES } from '../../lib/grid/dota';
import { clampItem, newId, type ArtItem, type ImageArtSource, type TextArtSource } from '../../lib/grid/doc';
import { activeGrid, useGrids } from '../../state/grids';
import { loadFile, saveFile } from '../../state/bgstore';
import { Sheet } from '../Sheet';
import { Segmented, Slider, Toggle } from '../ui';
import { GlyphLine } from './GridCanvas';

export type ArtKind = 'text' | 'image';

const TEXT_DEFAULT: TextArtSource = { kind: 'text', text: 'GG WP', size: 14, pitch: 11, step: ART_STEP, glyph: '@', bold: true, raw: false };
const IMAGE_DEFAULT: Omit<ImageArtSource, 'key'> = {
  kind: 'image',
  mode: 'edges',
  cols: 120,
  pitch: 5,
  step: 3,
  contrast: 1.25,
  brightness: 0,
  invert: false,
  ramp: RAMPS[0].chars,
  sharpness: 0.8,
  dither: true,
  cutoff: 0.04,
  edgeThreshold: 0.18,
  edgeBlur: 1,
  edgeGlyph: '.',
};

const IMAGE_PRESETS: { id: string; label: string; patch: Partial<Omit<ImageArtSource, 'key'>> }[] = [
  {
    id: 'edges-dots',
    label: 'Контуры точками',
    patch: { mode: 'edges', pitch: 5, step: 3, edgeThreshold: 0.18, edgeBlur: 1, edgeGlyph: '.' },
  },
  {
    id: 'edges-fine',
    label: 'Мелкий контур (2 ед.)',
    patch: { mode: 'edges', pitch: 4.5, step: 2, edgeThreshold: 0.14, edgeBlur: 1, edgeGlyph: '.' },
  },
  {
    id: 'tones-dense',
    label: 'Плотные тени (3 ед.)',
    patch: { mode: 'tones', pitch: 6, step: 3, contrast: 1.3, brightness: 0, sharpness: 0.85, dither: true, cutoff: 0.04, ramp: RAMPS[1].chars },
  },
];

export function ArtSheet({ open, kind, editing, onClose }: { open: boolean; kind: ArtKind; editing: ArtItem | null; onClose: () => void }) {
  const [text, setText] = useState<TextArtSource>(TEXT_DEFAULT);
  const [image, setImage] = useState<Omit<ImageArtSource, 'key'> & { key: string | null }>({ ...IMAGE_DEFAULT, key: null });
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const acceptImageBlob = async (f: Blob) => {
    if (f.size > 30 * 1024 * 1024) return setErr('Файл больше 30 МБ — возьми поменьше.');
    try {
      await createImageBitmap(f);
    } catch {
      return setErr('Не получилось прочитать картинку.');
    }
    const key = `gridart-${newId()}`;
    await saveFile(key, f);
    setErr(null);
    setImage((im) => ({ ...im, key }));
  };

  // editing an art: start from its settings
  useEffect(() => {
    if (!open) return;
    setErr(null);
    if (editing?.source.kind === 'text') setText({ ...TEXT_DEFAULT, ...editing.source });
    if (editing?.source.kind === 'image') setImage({ ...IMAGE_DEFAULT, mode: 'tones', ...editing.source });
  }, [open, editing]);

  // Ctrl+V: paste any image directly from clipboard when «Арт из картинки» is open
  useEffect(() => {
    if (!open || kind !== 'image') return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void acceptImageBlob(blob);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, kind]);

  useEffect(() => {
    let alive = true;
    if (!image.key) return setBmp(null);
    loadFile(image.key).then(async (blob) => {
      if (!blob || !alive) return;
      try {
        const b = await createImageBitmap(blob);
        if (!alive) return;
        setBmp(b);
        // a new picture starts as big as fits the grid
        if (editing?.source.kind !== 'image' || editing.source.key !== image.key) setImage((im) => ({ ...im, cols: fitCols(b, im.pitch) }));
      } catch {
        setErr('Не получилось прочитать картинку.');
      }
    });
    return () => {
      alive = false;
    };
  }, [image.key]);

  const result: ArtResult | null = useMemo(() => {
    if (!open) return null;
    try {
      if (kind === 'text') return text.text.trim() ? textArt(text) : null;
      return bmp && image.key ? imageArt(bmp, { ...image, key: image.key }) : null;
    } catch {
      return null;
    }
  }, [open, kind, text, image, bmp]);

  // an edited art stays where it is, a new one goes to the middle
  const at = (r: ArtResult) => (editing ? { x: editing.x, y: editing.y } : { x: Math.max(0, (CANVAS_W - r.w) / 2), y: Math.max(0, (CANVAS_H - r.h) / 2) });

  const place = () => {
    if (!result) return;
    const source: ArtItem['source'] = kind === 'text' ? text : { ...image, key: image.key! };
    const s = useGrids.getState();
    const base = { id: editing?.id ?? newId(), ...at(result) };
    const item = clampItem<ArtItem>({ ...base, type: 'art', rows: result.rows, step: result.step, w: result.w, h: result.h, source });
    s.editItems((l) => (editing ? l.map((i) => (i.id === editing.id ? item : i)) : [...l, item]));
    s.select(item.id);
    onClose();
  };

  const total = activeGrid(useGrids.getState()).items.length + (result?.rows.length ?? 0);
  const tooBig = result && (result.w > CANVAS_W || result.h > CANVAS_H);
  const minPitch = Math.ceil(glyphAdvance(kind === 'text' ? text.glyph : '@'));

  return (
    <Sheet wide open={open} onClose={onClose} title={kind === 'text' ? 'Арт из текста' : 'Арт из картинки'}>
      <div className="art">
        <div className="art__controls">
          {kind === 'text' ? (
            <>
              <Toggle on={!!text.raw} onChange={(raw) => setText({ ...text, raw, pitch: raw ? 8 : 11, step: raw ? 11 : ART_STEP })} label="Готовый ASCII-арт (вставить как есть)" />
              <label className="field">
                <span className="label">{text.raw ? 'Вставь готовый ASCII-арт' : 'Текст'}</span>
                <textarea
                  className="input"
                  rows={text.raw ? 6 : 2}
                  style={text.raw ? { fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'pre' } : undefined}
                  value={text.text}
                  onChange={(e) => setText({ ...text, text: e.target.value })}
                  placeholder={text.raw ? 'Вставь многострочный арт из символов…' : 'Например: GG WP'}
                />
              </label>
              {!text.raw && <Slider label="Высота букв, символов" value={text.size} min={4} max={30} step={1} onChange={(size) => setText({ ...text, size })} />}
              <Slider
                label="Плотность: шаг символов"
                value={text.pitch}
                min={Math.min(minPitch, 6)}
                max={26}
                step={0.5}
                onChange={(pitch) => setText({ ...text, pitch })}
                format={(v) => `${v} ед.`}
              />
              <Slider label="Шаг строк" value={text.step} min={2} max={24} step={0.5} onChange={(step) => setText({ ...text, step })} format={(v) => `${v} ед.`} />
              {!text.raw && (
                <>
                  <div className="field">
                    <span className="label">Символ</span>
                    <div className="art__glyphs">
                      {FILL_GLYPHS.map((g) => (
                        <button key={g} className={`gchip ${g === text.glyph ? 'is-on' : ''}`} onClick={() => setText({ ...text, glyph: g })}>
                          {g}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Toggle on={text.bold} onChange={(bold) => setText({ ...text, bold })} label="Жирные буквы" />
                </>
              )}
            </>
          ) : (
            <>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label className="btn">
                  {image.key ? 'Другая картинка…' : 'Выбрать картинку…'}
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) await acceptImageBlob(f);
                    }}
                  />
                </label>
                <span className="hint" style={{ margin: 0 }}>или нажми <b>Ctrl+V</b></span>
              </div>
              <div className="field">
                <span className="label">Режим рисования</span>
                <Segmented
                  small
                  value={image.mode ?? 'tones'}
                  options={[
                    { value: 'edges', label: 'Контуры (точками)' },
                    { value: 'tones', label: 'Тоновый (тени)' },
                  ]}
                  onChange={(m) => {
                    const mode = m as 'edges' | 'tones';
                    setImage((im) => {
                      const nextPitch = mode === 'edges' ? 5 : 6.5;
                      const nextStep = mode === 'edges' ? 3 : 3.5;
                      return {
                        ...im,
                        mode,
                        pitch: nextPitch,
                        step: nextStep,
                        cols: bmp ? Math.min(240, fitCols(bmp, nextPitch)) : im.cols,
                      };
                    });
                  }}
                />
              </div>
              <div className="field">
                <span className="label">Быстрые пресеты</span>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {IMAGE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={() =>
                        setImage((im) => {
                          const nextPitch = p.patch.pitch ?? im.pitch;
                          return {
                            ...im,
                            ...p.patch,
                            cols: bmp ? Math.min(240, fitCols(bmp, nextPitch)) : im.cols,
                          };
                        })
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <Slider label="Размер: символов в ширину" value={image.cols} min={10} max={260} step={1} onChange={(cols) => setImage({ ...image, cols })} />
              <Slider label="Плотность: шаг символов" value={image.pitch} min={3} max={20} step={0.5} onChange={(pitch) => setImage({ ...image, pitch })} format={(v) => `${v} ед.`} />
              <Slider label="Шаг строк" value={image.step} min={2} max={24} step={0.5} onChange={(step) => setImage({ ...image, step })} format={(v) => `${v} ед.`} />
              {image.mode === 'edges' ? (
                <>
                  <Slider
                    label="Детализация линий"
                    value={Math.round((0.65 - (image.edgeThreshold ?? 0.18)) * 100)}
                    min={10}
                    max={60}
                    step={1}
                    onChange={(v) => setImage({ ...image, edgeThreshold: Number((0.65 - v / 100).toFixed(2)) })}
                    format={(v) => `${v}%`}
                  />
                  <Slider
                    label="Сглаживание шума"
                    value={image.edgeBlur ?? 1}
                    min={0}
                    max={3}
                    step={1}
                    onChange={(edgeBlur) => setImage({ ...image, edgeBlur })}
                    format={(v) => (v === 0 ? 'выкл' : `${v}`)}
                  />
                  <div className="field">
                    <span className="label">Символ контура</span>
                    <div className="art__glyphs">
                      {EDGE_GLYPHS.map((g) => (
                        <button
                          key={g}
                          type="button"
                          className={`gchip ${g === (image.edgeGlyph || '.') ? 'is-on' : ''}`}
                          onClick={() => setImage({ ...image, edgeGlyph: g })}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <Slider
                    label="Резкость и контуры"
                    value={image.sharpness ?? 0}
                    min={0}
                    max={2}
                    step={0.05}
                    onChange={(sharpness) => setImage({ ...image, sharpness })}
                    format={(v) => (v === 0 ? 'выкл' : `${Math.round(v * 100)}%`)}
                  />
                  <Slider label="Контраст" value={image.contrast} min={0.5} max={3} step={0.05} onChange={(contrast) => setImage({ ...image, contrast })} format={(v) => v.toFixed(2)} />
                  <Slider
                    label="Яркость"
                    value={image.brightness}
                    min={-0.5}
                    max={0.5}
                    step={0.02}
                    onChange={(brightness) => setImage({ ...image, brightness })}
                    format={(v) => (v > 0 ? '+' : '') + v.toFixed(2)}
                  />
                  <Slider
                    label="Отсечка фона (убрать лишнее)"
                    value={image.cutoff ?? 0}
                    min={0}
                    max={0.45}
                    step={0.01}
                    onChange={(cutoff) => setImage({ ...image, cutoff })}
                    format={(v) => (v === 0 ? 'выкл' : `${Math.round(v * 100)}%`)}
                  />
                  <div className="field">
                    <span className="label">Символы</span>
                    <Segmented small value={image.ramp} options={RAMPS.map((r) => ({ value: r.chars, label: r.label, title: r.chars.trim() }))} onChange={(ramp) => setImage({ ...image, ramp })} />
                  </div>
                  <Toggle on={!!image.dither} onChange={(dither) => setImage({ ...image, dither })} label="Дизеринг полутонов (плавные тени)" />
                  <Toggle on={image.invert} onChange={(invert) => setImage({ ...image, invert })} label="Наоборот: символы на другой части картинки" />
                </>
              )}
            </>
          )}
          {err && <p className="c-bad small">{err}</p>}
        </div>
        <div className="art__preview">
          <div className="art__stage">
            {result ? (
              // the whole grid, the art where it will stand: its real size against the canvas
              <svg viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`} fill={LABEL_COLOR}>
                {result.rows.map((r, i) => (
                  <GlyphLine key={i} text={r.text} x={at(result).x + r.dx} y={at(result).y + i * result.step} />
                ))}
              </svg>
            ) : (
              <p className="muted small">{kind === 'text' ? 'Введи текст' : 'Выбери картинку'}</p>
            )}
          </div>
          {result && (
            <p className="hint">
              {result.rows.length} строк = {result.rows.filter((r) => r.text.trim()).length} категорий, {Math.round(result.w)}×{Math.round(result.h)} из {CANVAS_W}×{CANVAS_H}.
              Символы — только из шрифта Доты, поэтому в игре они встанут так же.
            </p>
          )}
          {tooBig && <p className="warn small">Арт больше сетки: уменьши размер или плотность, иначе край не будет виден.</p>}
          {total > SLOW_CATEGORIES && <p className="warn small">В сетке будет больше {SLOW_CATEGORIES} категорий — Дота может тормозить на экране героев.</p>}
          <div className="row">
            <button className="btn btn--accent" disabled={!result} onClick={place}>
              {editing ? 'Обновить на сетке' : 'Поставить на сетку'}
            </button>
            <button className="btn btn--ghost" onClick={onClose}>
              Отмена
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

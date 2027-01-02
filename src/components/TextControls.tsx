import type { Units } from '../core/types';
import { fromMillimetres, toMillimetres } from '../core/units';
import { displayNumber } from '../utils/displayNumber';
import { NumberInput } from './NumberInput';
import { fontSamplePolylines, strokeFonts } from '../text/fonts';
import type { TextLayoutSettings } from '../text/types';

type Props = {
  text: string;
  layout: TextLayoutSettings;
  units?: Units;
  scale?: number;
  page: number;
  pageCount: number;
  sourcePages: number;
  importWarnings: string[];
  onText: (text: string) => void;
  onLayout: (change: Partial<TextLayoutSettings>) => void;
  onPage: (page: number) => void;
};

function FontSample({ fontId }: { fontId: string }) {
  const lines = fontSamplePolylines(fontId);
  return <svg className="font-sample" viewBox="0 0 90 20" role="img" aria-label="Selected writing font sample">
    {lines.map((points, index) => <polyline key={index} points={points.map((point) => `${point.x},${point.y}`).join(' ')} />)}
  </svg>;
}

export function TextControls({ text, layout, units = 'mm', scale = 1, page, pageCount, sourcePages, importWarnings, onText, onLayout, onPage }: Props) {
  const physical = (value: number) => fromMillimetres(value * scale, units);
  const logical = (value: number) => toMillimetres(value, units) / scale;
  const usableWidth = physical(layout.pageWidthMm - layout.marginLeftMm - layout.marginRightMm);
  const usableHeight = physical(layout.pageHeightMm - layout.marginTopMm - layout.marginBottomMm);
  return <section className="text-controls" aria-labelledby="text-controls-title">
    <h3 id="text-controls-title">Text / document</h3>
    <div className="control-group text-editor-group">
      <label>Editable plain text<textarea rows={10} maxLength={500_000} value={text} placeholder="Type text here, or import a DOCX / text PDF…" onChange={(event) => onText(event.target.value)} /></label>
      <small className="field-help">Documents stay local and are extracted as plain text. The selected writing font replaces document fonts; exact formatting is not preserved. Scanned PDFs require OCR. Legacy .doc files must be converted to .docx.</small>
      {sourcePages > 1 && <div className="document-pages">Imported source: {sourcePages} pages. Visible “DOCUMENT PAGE BREAK” markers preserve boundaries.</div>}
      {importWarnings.length > 0 && <div role="status" aria-live="polite" aria-label="Document import notices">{importWarnings.map((warning) => <div className="inline-warning" key={warning}>{warning}</div>)}</div>}
    </div>
    <div className="control-group font-controls">
      <h4 className="control-subheading">Writing style</h4>
      <label>Writing font<select value={layout.fontId} onChange={(event) => onLayout({ fontId: event.target.value })}>{strokeFonts.map((font) => <option key={font.id} value={font.id}>{font.name} — single-line</option>)}</select></label>
      <FontSample fontId={layout.fontId} />
      <small className="field-help">True centerline stroke fonts: one plotted line per stored stroke. These are not outline fonts. Bundled under MIT; notice in public/fonts/LICENSE.txt.</small>
    </div>
    <details className="settings-disclosure text-layout-settings" open>
      <summary>Physical text layout</summary>
      <div className="grid">
        <label>Text size ({units})<NumberInput min={0} max={physical(100)} step="any" value={physical(layout.fontSizeMm)} onValue={(value) => onLayout({ fontSizeMm: logical(value) })} /></label>
        <label>Line spacing (×)<NumberInput min="0" max="10" step="any" value={layout.lineSpacing} onValue={(value) => onLayout({ lineSpacing: value })} /></label>
        <label>Letter spacing ({units})<NumberInput min={physical(-layout.fontSizeMm * .5)} max={physical(100)} step="any" value={physical(layout.letterSpacingMm)} onValue={(value) => onLayout({ letterSpacingMm: logical(value) })} /></label>
        <label>Alignment<select value={layout.alignment} onChange={(event) => onLayout({ alignment: event.target.value as TextLayoutSettings['alignment'] })}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
      </div>
      <small className="field-help">Current wrapping area {displayNumber(usableWidth)} × {displayNumber(usableHeight)} {units}. Use Reflow text to apply the drawable area to wrapping and pagination.</small>
    </details>
    <div className={`page-picker ${pageCount > 1 ? 'has-overflow' : ''}`}><b>Output page {Math.min(page + 1, pageCount)} of {pageCount}</b>{pageCount > 1 && <span>Content continues onto separate jobs; nothing is clipped or shrunk.</span>}<div><button type="button" disabled={page <= 0} onClick={() => onPage(page - 1)}>Previous</button><button type="button" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>Next</button></div></div>
  </section>;
}

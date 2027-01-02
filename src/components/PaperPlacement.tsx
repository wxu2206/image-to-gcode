import { useRef, useState } from 'react';
import { boundsHeight, boundsWidth, containsBounds, type fitToDrawable } from '../core/paper';
import type { Bounds } from '../core/transform';
import type { Units } from '../core/types';
import { displayNumber } from '../utils/displayNumber';

type Props = {
  units: Units;
  loaded: boolean;
  ready: boolean;
  canCentre: boolean;
  canUndo: boolean;
  fit: ReturnType<typeof fitToDrawable>;
  textSize?: number;
  reflow?: { width: number; height: number; canApply: boolean };
  onFit: () => void;
  onCentre: () => void;
  onReflow: () => void;
  onUndo: () => void;
};

export function PaperPlacement({ units, loaded, ready, canCentre, canUndo, fit, textSize, reflow, onFit, onCentre, onReflow, onUndo }: Props) {
  const [showFit, setShowFit] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const apply = (operation: () => void) => {
    setShowFit(false);
    heading.current?.focus();
    operation();
  };
  const size = (width: number, height: number) => `${displayNumber(width)} × ${displayNumber(height)} ${units}`;
  return <section className="control-group paper-placement" aria-labelledby="paper-placement-title">
    <h3 id="paper-placement-title" ref={heading} tabIndex={-1}>Place on paper</h3>
    <div className="placement-actions">
      <button type="button" disabled={!ready || !fit} aria-expanded={showFit} aria-controls="paper-fit-proposal"
        onClick={() => setShowFit((value) => !value)}>Fit to drawable area</button>
      <button type="button" disabled={!ready || !canCentre} onClick={() => apply(onCentre)}>Centre on paper</button>
      {canUndo && <button type="button" onClick={() => apply(onUndo)}>Undo paper placement</button>}
    </div>
    <div id="paper-fit-proposal" hidden={!showFit}>
      {fit && ready && <div className="paper-fit-proposal">
        <p>Proposed output {size(fit.placement.outputWidth, fit.placement.outputHeight)} · {displayNumber(fit.scale * 100)}% of current scale.</p>
        {(Math.abs(fit.footprint.width - fit.placement.outputWidth) > 1e-9 || Math.abs(fit.footprint.height - fit.placement.outputHeight) > 1e-9)
          && <p>Footprint on paper {size(fit.footprint.width, fit.footprint.height)}.</p>}
        {textSize !== undefined && <p>Text size {displayNumber(textSize)} → {displayNumber(textSize * fit.scale)} {units}. Existing line and page breaks are preserved.</p>}
        <button type="button" onClick={() => apply(onFit)}>{textSize === undefined ? 'Apply fit' : 'Apply text scaling'}</button>
      </div>}
    </div>
    {reflow && <div className="paper-fit-proposal">
      <p>Reflow wraps and paginates within {size(reflow.width, reflow.height)} at {displayNumber(textSize ?? 0)} {units} text size. It sets rotation to 0°.</p>
      <button type="button" disabled={!reflow.canApply} onClick={() => apply(onReflow)}>Reflow text to drawable area</button>
    </div>}
    {loaded && !ready && <small className="field-help">Fit and centre need a completed drawing with working paths.</small>}
  </section>;
}

export function PaperPreviewLegend({ work, sheet, inner, drawable, working, travel, toolpath }: {
  work: Bounds; sheet: Bounds | null; inner: Bounds | null; drawable: Bounds | null;
  working: Bounds | null; travel: Bounds | null; toolpath: boolean;
}) {
  const machineWorkOverflow = working && !containsBounds(work, working);
  const machineTravelOverflow = travel && !containsBounds(work, travel);
  // Allow negligible floating-point differences when comparing millimetre and inch representations.
  const paperOverflow = working && inner && !containsBounds(inner, working, 1e-9);
  return <div className="paper-preview-key" id="paper-preview-key">
    <ul className="paper-legend" aria-label="Preview legend">
      <li><i className="key-machine" />Machine work area</li>
      {sheet && <li><i className="key-sheet" />Paper</li>}
      {inner && <li><i className="key-margins" />Inner margins</li>}
      {drawable && <li><i className="key-drawable" />Drawable area</li>}
      {toolpath && <><li><i className="key-working" />Working paths</li><li><i className="key-travel" />Travel / parking</li></>}
      {toolpath && paperOverflow && <li><i className="key-paper-overflow" />Paper / margin overflow</li>}
      {toolpath && (machineWorkOverflow || machineTravelOverflow) && <li><i className="key-machine-overflow" />Machine-bound violation</li>}
    </ul>
    <div className="paper-preview-notices" role="status">
      {sheet && !containsBounds(work, sheet, 1e-9) && <p>The paper extends beyond the machine work area.</p>}
      {machineWorkOverflow && <p>Working paths exceed the machine work area. Reduce the size or move the drawing inside the machine boundary.</p>}
      {machineTravelOverflow && <p>Travel or parking moves exceed the machine work area. Check the job placement before exporting.</p>}
      {working && drawable && (boundsWidth(working) > boundsWidth(drawable) + 1e-9 || boundsHeight(working) > boundsHeight(drawable) + 1e-9) &&
        <p>The drawing exceeds the drawable {boundsWidth(working) > boundsWidth(drawable) + 1e-9 ? (boundsHeight(working) > boundsHeight(drawable) + 1e-9 ? 'width and height' : 'width') : 'height'}. Use Fit to drawable area or reduce the size.</p>}
      {paperOverflow && <p>Working paths cross the paper or its margins. Move the drawing into the highlighted area; paper overflow is advisory.</p>}
    </div>
  </div>;
}

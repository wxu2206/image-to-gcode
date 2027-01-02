import { boundsHeight, boundsWidth, placeTextFrame } from '../core/paper';
import type { Bounds } from '../core/transform';
import type { Settings } from '../core/types';
import { toMillimetres } from '../core/units';
import type { TextLayoutSettings } from './types';

export function textFrame(layout: TextLayoutSettings) {
  return {
    pageWidthMm: layout.pageWidthMm, pageHeightMm: layout.pageHeightMm,
    marginTopMm: layout.marginTopMm, marginRightMm: layout.marginRightMm,
    marginBottomMm: layout.marginBottomMm, marginLeftMm: layout.marginLeftMm,
  };
}

export function textOutputScale(settings: Settings, layout: TextLayoutSettings) {
  return toMillimetres(settings.outputWidth, settings.units) / layout.pageWidthMm;
}

export function reflowTextFrame(settings: Settings, layout: TextLayoutSettings, drawable: Bounds) {
  const scale = textOutputScale(settings, layout);
  return {
    placement: placeTextFrame(settings, drawable),
    frame: {
      pageWidthMm: toMillimetres(boundsWidth(drawable), settings.units) / scale,
      pageHeightMm: toMillimetres(boundsHeight(drawable), settings.units) / scale,
      marginTopMm: 0, marginRightMm: 0, marginBottomMm: 0, marginLeftMm: 0,
    },
  };
}

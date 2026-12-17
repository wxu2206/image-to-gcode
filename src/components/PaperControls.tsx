import { useState } from 'react';
import {
  boundsHeight, boundsWidth, paperAreas, paperDimensions, paperError,
  type PaperSetup,
} from '../core/paper';
import { capturePlacementDefaults, loadSetupPresets, MAX_SETUP_NAME, presetPlacement, saveSetupPresets, type SetupPreset } from '../core/setupPresets';
import { MAX_DIMENSION } from '../core/machine';
import type { MachineProfile, Settings } from '../core/types';
import { fromMillimetres, toMillimetres } from '../core/units';
import { displayNumber } from '../utils/displayNumber';
import { NumberInput } from './NumberInput';

const marginFields = [
  ['topMm', 'Top margin'], ['rightMm', 'Right margin'], ['bottomMm', 'Bottom margin'], ['leftMm', 'Left margin'],
] as const;

const sizeNames = { a4: 'A4', letter: 'Letter', custom: 'Custom' };

type Props = {
  paper: PaperSetup;
  areas: ReturnType<typeof paperAreas>;
  settings: Settings;
  profiles: MachineProfile[];
  profileId: string;
  storageNotice: string;
  onPaper: (paper: PaperSetup) => void;
  onApply: (preset: SetupPreset, includePlacement: boolean) => void;
};

export function PaperControls({ paper, areas, settings, profiles, profileId, storageNotice, onPaper, onApply }: Props) {
  const { units } = settings;
  const { width, height } = paperDimensions(paper);
  const dimension = (value: number) => displayNumber(fromMillimetres(value, units));
  const field = (key: keyof Omit<PaperSetup, 'size' | 'orientation'>, name: string, min?: number) =>
    <label key={key}>{name} ({units})<NumberInput min={min} step="any" value={fromMillimetres(paper[key], units)}
      onValue={(value) => onPaper({ ...paper, [key]: toMillimetres(value, units) })} /></label>;

  return <section className="control-group paper-controls" aria-labelledby="paper-setup-title">
    <h3 id="paper-setup-title">Paper setup</h3>
    <div className="grid">
      <label>Paper size<select value={paper.size} onChange={(event) => onPaper({ ...paper, size: event.target.value as PaperSetup['size'] })}>
        {Object.entries(sizeNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
      <label>Orientation<select value={paper.orientation} onChange={(event) => onPaper({ ...paper, orientation: event.target.value as PaperSetup['orientation'] })}>
        <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
      </select></label>
      {paper.size === 'custom' && <>{field('customWidthMm', 'Custom side 1', 0)}{field('customHeightMm', 'Custom side 2', 0)}</>}
    </div>
    <p className="field-help">Paper {dimension(width)} × {dimension(height)} {units}
      {areas.drawable && <> · Drawable {displayNumber(boundsWidth(areas.drawable))} × {displayNumber(boundsHeight(areas.drawable))} {units}</>}
    </p>
    {areas.issue && <p className="inline-warning" role="status">{areas.issue}</p>}
    <details className="settings-disclosure">
      <summary>Margins and paper position</summary>
      <div className="grid">
        {marginFields.map(([key, name]) => field(key, name, 0))}
        {field('xMm', 'Paper X')}
        {field('yMm', 'Paper Y')}
      </div>
      <small className="field-help">Paper X and Y locate the lower-left paper corner from machine (0, 0).</small>
    </details>
    <SetupPresets paper={paper} settings={settings} profiles={profiles} profileId={profileId} onApply={onApply} />
    {storageNotice && <small className="inline-warning" role="status">{storageNotice}</small>}
  </section>;
}

function SetupPresets({ paper, settings, profiles, profileId, onApply }: Pick<Props, 'paper' | 'settings' | 'profiles' | 'profileId' | 'onApply'>) {
  const [stored, setStored] = useState(loadSetupPresets);
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [includePlacement, setIncludePlacement] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const preset = stored.presets.find((item) => item.id === selection);
  const profile = profiles.find((item) => item.id === preset?.profileId);
  const dimensions = preset && paperDimensions(preset.paper);
  const placement = preset && presetPlacement(preset, settings.units);
  const number = (value: number) => displayNumber(fromMillimetres(value, settings.units));
  const applyPlacement = includePlacement && placement
    && Math.abs(placement.offsetX) <= MAX_DIMENSION && Math.abs(placement.offsetY) <= MAX_DIMENSION;
  const duplicateName = stored.presets.some((item) => item.id !== selection && item.name.toLowerCase() === name.trim().toLowerCase());
  const persist = (presets: SetupPreset[], success: string) => {
    const error = saveSetupPresets(presets);
    setStored(error ? { ...stored, notice: error } : { presets, notice: success });
    return !error;
  };
  const save = () => {
    const next = {
      id: crypto.randomUUID(),
      name: name.trim(), paper, profileId, placement: capturePlacementDefaults(settings),
    };
    if (persist([...stored.presets, next], 'Setup preset saved.')) {
      setSelection(next.id);
      setIncludePlacement(false);
      setConfirmDelete(false);
    }
  };

  return <details className="settings-disclosure">
    <summary>Setup presets</summary>
    <label>Saved setup<select value={selection} onChange={(event) => {
      const id = event.target.value;
      setSelection(id);
      setName(stored.presets.find((item) => item.id === id)?.name ?? '');
      setIncludePlacement(false);
      setConfirmDelete(false);
    }}>
      <option value="">New preset</option>
      {stored.presets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {preset && dimensions && placement && <>
      <div className="field-help">
        <p>Apply {sizeNames[preset.paper.size]} {preset.paper.orientation}, {number(dimensions.width)} × {number(dimensions.height)} {settings.units}.</p>
        <p>Margins (top, right, bottom, left) {marginFields.map(([key]) => number(preset.paper[key])).join(', ')} {settings.units}.</p>
        <p>Paper X {number(preset.paper.xMm)}, Y {number(preset.paper.yMm)} {settings.units}. Profile {profile?.name ?? 'missing'}.</p>
      </div>
      <label className="check"><input type="checkbox" checked={includePlacement} onChange={(event) => setIncludePlacement(event.target.checked)} /> Apply drawing position, rotation, and aspect lock</label>
      {includePlacement && <p className="field-help">Drawing X {displayNumber(placement.offsetX)}, Y {displayNumber(placement.offsetY)} {settings.units} · {placement.rotationDeg}° · aspect lock {placement.lockAspect ? 'on' : 'off'}.</p>}
      <small className="field-help">Drawing dimensions and text layout are preserved.</small>
      {!profile && <p className="inline-warning">This preset’s machine profile is missing. Select an available profile and save a new preset.</p>}
      {includePlacement && !applyPlacement && <p className="inline-warning">The saved drawing offsets exceed the range in the current units. Clear the placement option to apply the paper and profile.</p>}
    </>}
    <label>Preset name<input maxLength={MAX_SETUP_NAME} value={name} onChange={(event) => setName(event.target.value)} /></label>
    <div className="placement-actions">
      {preset ? <>
        <button type="button" disabled={!profile || (includePlacement && !applyPlacement)} onClick={() => { onApply(preset, includePlacement); setStored({ ...stored, notice: 'Setup preset applied.' }); }}>Apply preset</button>
        <button type="button" disabled={!name.trim() || duplicateName || name.trim() === preset.name} onClick={() => persist(stored.presets.map((item) => item.id === preset.id ? { ...item, name: name.trim() } : item), 'Setup preset renamed.')}>Rename preset</button>
        <button type="button" onClick={() => setConfirmDelete(true)}>Delete preset</button>
      </> : <button type="button" disabled={!name.trim() || duplicateName || Boolean(paperError(paper))} onClick={save}>Save current setup</button>}
    </div>
    {duplicateName && <small className="inline-warning">Choose a unique preset name.</small>}
    {preset && confirmDelete && <div className="placement-actions">
      <button type="button" onClick={() => {
        if (persist(stored.presets.filter((item) => item.id !== preset.id), 'Setup preset deleted.')) {
          setSelection(''); setName(''); setIncludePlacement(false); setConfirmDelete(false);
        }
      }}>Confirm delete</button>
      <button type="button" onClick={() => setConfirmDelete(false)}>Cancel</button>
    </div>}
    {stored.notice && <small className="field-help" role="status">{stored.notice}</small>}
  </details>;
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaults, loadProfiles, loadSettings } from './machine';
import { defaultPaper } from './paper';
import { capturePlacementDefaults, loadPaper, loadSetupPresets, presetPlacement, savePaper, saveSetupPresets, type SetupPreset } from './setupPresets';

const preset: SetupPreset = {
  id: 'test', name: 'Corner sheets', profileId: 'custom-test',
  paper: { ...defaultPaper, orientation: 'landscape', xMm: 12.7, bottomMm: 16 },
  placement: capturePlacementDefaults({ ...defaults, units: 'in', offsetX: 0.5, offsetY: 1.25, rotationDeg: 90 }),
};

beforeEach(() => localStorage.clear());

describe('saved paper setups', () => {
  it('migrates legacy job settings without rewriting physical size, offsets, or profiles', () => {
    const legacy = { ...defaults, units: 'in', outputWidth: 2.75, outputHeight: 1.25, offsetX: 4, offsetY: 1, rotationDeg: -33, invertX: true };
    localStorage.setItem('i2g-settings', JSON.stringify(legacy));
    localStorage.setItem('i2g-profiles', JSON.stringify([{ id: 'custom-test', name: 'Custom pen', kind: 'pen' }]));
    localStorage.setItem('i2g-profile', 'custom-test');
    expect(loadPaper()).toEqual({ paper: defaultPaper, notice: '' });
    expect(loadSetupPresets()).toEqual({ presets: [], notice: '' });
    expect(loadSettings()).toEqual(legacy);
    expect(loadProfiles().find(({ id }) => id === preset.profileId)?.name).toBe('Custom pen');
    expect(localStorage.getItem('i2g-profile')).toBe('custom-test');
  });

  it('round-trips settings in millimetres and keeps profile configuration in existing storage', () => {
    expect(savePaper(preset.paper)).toBe('');
    expect(saveSetupPresets([preset])).toBe('');
    expect(loadPaper().paper).toEqual(preset.paper);
    const restored = loadSetupPresets().presets[0];
    expect(restored).toEqual(preset);
    expect(presetPlacement(restored, 'mm')).toEqual({ offsetX: 12.7, offsetY: 31.75, rotationDeg: 90, lockAspect: true });
    expect(presetPlacement(restored, 'in')).toEqual({ offsetX: 0.5, offsetY: 1.25, rotationDeg: 90, lockAspect: true });
    expect(localStorage.getItem('i2g-profiles')).toBeNull();
  });

  it('reconstructs only setup fields and skips malformed or duplicate records', () => {
    const withContent = { ...preset, text: 'source content', gcode: 'G1', paper: { ...preset.paper, document: 'uploaded file' } };
    expect(saveSetupPresets([withContent])).toBe('');
    const key = 'i2g-setup-presets-v1';
    expect(localStorage.getItem(key)).not.toMatch(/source content|uploaded file|gcode/);
    localStorage.setItem(key, JSON.stringify([null, withContent, preset, { ...preset, id: 'bad', paper: { ...preset.paper, rightMm: 500 } }]));
    expect(loadSetupPresets()).toEqual({ presets: [preset], notice: expect.stringMatching(/invalid/i) });
    localStorage.setItem(key, '{broken');
    expect(loadSetupPresets()).toEqual({ presets: [], notice: expect.stringMatching(/could not be read/i) });
  });

  it('handles unavailable storage and preserves the last valid setup', () => {
    expect(savePaper(preset.paper)).toBe('');
    savePaper({ ...preset.paper, topMm: -1 });
    expect(loadPaper().paper).toEqual(preset.paper);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Full'); });
    expect(saveSetupPresets([preset])).toMatch(/could not be saved locally/i);
    expect(savePaper(preset.paper)).toMatch(/could not be saved locally/i);
    write.mockRestore();
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Disabled'); });
    expect(loadSetupPresets().notice).toMatch(/could not be read/i);
    expect(loadPaper().paper).toEqual(defaultPaper);
    read.mockRestore();
  });
});

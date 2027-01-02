import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMovements, generate, statistics } from './core/gcode';
import { defaults, profiles } from './core/machine';
import type { MachineProfile, Settings, Toolpath } from './core/types';
import { decodeImageFile, readImagePixels, readSvgFile } from './image/loadImage';
import { App } from './main';
import { layoutText } from './text/layout';
import { PAGE_BREAK, type TextSource } from './text/types';

vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: vi.fn() }) }));
vi.mock('./image/loadImage', async (importOriginal) => ({
  ...await importOriginal<typeof import('./image/loadImage')>(),
  decodeImageFile: vi.fn(), readImagePixels: vi.fn(), readSvgFile: vi.fn(),
}));

const toolpath: Toolpath = { width: 10, height: 10, mode: 'contour', paths: [{ id: 'line', kind: 'work', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }] };
const generated = generate(toolpath, defaults, profiles[0]);
const stats = statistics(generated.moves, undefined, { machineKind: 'cnc', safeZ: defaults.safeZ, precision: defaults.precision });
const timings = {
  imageMs: 0, reductionMs: 0, extractionMs: 0, orderingMs: 0, movementMs: 0, gcodeMs: 0,
  statisticsMs: 0, totalMs: 0, pathCount: 1, pointCount: 2, movementCount: stats.movementCount,
  gcodeCharacters: 0, packedMovementBytes: 0, transferBytes: 0, sourceSegmentCount: 1, flattenedPointCount: 2,
};

// Deterministic worker boundary: real canonical statistics, asynchronous messages,
// and tracked termination. This tests orchestration, not browser canvas rendering.
class TestWorker {
  static instances: TestWorker[] = [];
  static timedPreview = false;
  static layOutText = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  runId = 0;
  previewRequestId = 0;
  writingJob?: { toolpath: Toolpath; settings: Settings };
  terminate = vi.fn(() => { this.terminated = true; });
  constructor() { TestWorker.instances.push(this); }
  postMessage(request: {
    type: string; id: number; requestId?: number; outputKey?: string;
    source?: { kind: string; document?: TextSource }; settings?: Settings; profile?: MachineProfile;
  }) {
    if (request.type === 'run') this.runId = request.id;
    if (request.type === 'prepare-preview') this.previewRequestId = request.requestId ?? 0;
    queueMicrotask(() => {
      if (this.terminated) return;
      const send = (data: unknown) => this.onmessage?.({ data } as MessageEvent);
      if (request.type === 'run') {
        if (TestWorker.layOutText && request.source?.kind === 'text' && request.source.document && request.settings && request.profile) {
          const { settings, profile } = request;
          const { toolpath, info } = layoutText(request.source.document);
          const built = buildMovements(toolpath, settings, profile);
          const pageStats = statistics(built.moves, undefined, { machineKind: profile.kind, safeZ: settings.safeZ, precision: settings.precision });
          this.writingJob = { toolpath, settings };
          send({
            type: 'result', id: request.id, warnings: info.warnings, stats: pageStats, textPage: info,
            timings: { ...timings, pathCount: toolpath.paths.length, movementCount: pageStats.movementCount },
            sentAt: performance.timeOrigin + performance.now(),
          });
        } else send({ type: 'result', id: request.id, warnings: [], stats, timings, sentAt: performance.timeOrigin + performance.now() });
      }
      if (request.type === 'prepare-preview') {
        const moves = TestWorker.timedPreview ? generated.moves : [];
        const endMinutes = Float64Array.from(moves, (_, index) => (index + 1) * 0.3 / moves.length);
        send({ type: 'preview-result', id: request.id, requestId: request.requestId, moves, timing: { endMinutes: endMinutes.buffer, totalMinutes: TestWorker.timedPreview ? 0.3 : 0 }, segments: moves.length, previewMs: 0 });
      }
      if (request.type === 'serialize-gcode') {
        const { code } = this.writingJob && request.profile
          ? generate(this.writingJob.toolpath, this.writingJob.settings, request.profile) : generated;
        send({ type: 'gcode-result', id: request.id, requestId: request.requestId, outputKey: request.outputKey, code, characters: code.length, lines: code.trim().split('\n').length });
      }
      if (request.type === 'extract') send({ type: 'error', id: request.id, message: 'Corrupt document fixture.' });
    });
  }
}

const picker = (label: string) => screen.getAllByLabelText(label)[0];
const choose = (file: File, label = 'Choose image or SVG') => fireEvent.change(picker(label), { target: { files: [file] } });
const openInspector = async () => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Open G-code inspector' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Open G-code inspector' }));
  await screen.findByRole('textbox', { name: 'Search G-code' });
};

beforeEach(() => {
  localStorage.clear();
  TestWorker.instances = [];
  TestWorker.timedPreview = false;
  TestWorker.layOutText = false;
  vi.stubGlobal('Worker', TestWorker);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.mocked(decodeImageFile).mockResolvedValue({ naturalWidth: 10, naturalHeight: 10, removeAttribute: vi.fn() } as unknown as HTMLImageElement);
  vi.mocked(readImagePixels).mockReturnValue({ width: 10, height: 10, data: new Uint8ClampedArray(400) } as ImageData);
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('App workflow regressions', () => {
  it('offers a native link to the static guides without leaving the current job', () => {
    render(<App />);
    const link = screen.getByRole('link', { name: 'Guides' });
    expect(link.getAttribute('href')).toBe('#about-converter');
    expect(link.hasAttribute('target')).toBe(false);
  });

  it.each(['during playback', 'after completion', 'after clearing text'])('invalidates elapsed time and obsolete animation callbacks %s', async (scenario) => {
    TestWorker.timedPreview = true;
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callbacks.push(callback); return callbacks.length; });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    render(<App />);
    fireEvent.change(screen.getByLabelText('Source workflow'), { target: { value: 'document' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Editable plain text' }), { target: { value: 'PLAY THIS' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Play toolpath playback' }) as HTMLButtonElement).disabled).toBe(false));
    const obsoleteWorker = TestWorker.instances[TestWorker.instances.length - 1];
    fireEvent.click(screen.getByRole('button', { name: 'Play toolpath playback' }));
    const stale = callbacks[callbacks.length - 1];
    await act(async () => stale(performance.now() + (scenario === 'after completion' ? 20_000 : 9_000)));
    expect(screen.queryByText('0:00 / 0:00')).toBeNull();
    if (scenario === 'after clearing text') fireEvent.change(screen.getByRole('textbox', { name: 'Editable plain text' }), { target: { value: '' } });
    else fireEvent.change(screen.getByLabelText('Source workflow'), { target: { value: 'artwork' } });
    expect(screen.getByText('0:00 / 0:00')).toBeTruthy();
    await act(async () => stale(performance.now() + 60_000));
    await act(async () => {
      obsoleteWorker.onmessage?.({ data: { type: 'result', id: obsoleteWorker.runId, warnings: [], stats, timings, sentAt: performance.timeOrigin + performance.now() } } as MessageEvent);
      obsoleteWorker.onmessage?.({ data: { type: 'preview-result', id: obsoleteWorker.runId, requestId: obsoleteWorker.previewRequestId, moves: generated.moves,
        timing: { endMinutes: Float64Array.from(generated.moves, (_, index) => (index + 1) * 0.3 / generated.moves.length).buffer, totalMinutes: 0.3 }, segments: generated.moves.length, previewMs: 0 } } as MessageEvent);
    });
    expect(screen.getByText('0:00 / 0:00')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Play toolpath playback' }) as HTMLButtonElement).disabled).toBe(true);
    expect(cancel).toHaveBeenCalled();
  });

  it('keeps search summaries accurate when matching, clearing and regenerating text G-code', async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('Source workflow'), { target: { value: 'document' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Editable plain text' }), { target: { value: 'ONE' } });
    await openInspector();
    const search = screen.getByRole('textbox', { name: 'Search G-code' });
    fireEvent.change(search, { target: { value: 'NO_MATCH_TEST' } });
    expect(screen.getByText('No matching G-code lines')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'G21' } });
    expect(screen.getByText(/Showing \d+ lines from the match/)).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText(/Showing \d+ lines from the start/)).toBeTruthy();
    fireEvent.change(search, { target: { value: 'NO_MATCH_TEST' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Editable plain text' }), { target: { value: 'TWO' } });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search G-code' })).toBeNull());
    await openInspector();
    expect(screen.getByText('No matching G-code lines')).toBeTruthy();
  });

  it('shows clean Safe Z and preflight values after repeated unit changes', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('Advanced settings'));
    for (let index = 0; index < 10; index += 1) {
      fireEvent.change(screen.getByLabelText('Units'), { target: { value: 'in' } });
      fireEvent.change(screen.getByLabelText('Units'), { target: { value: 'mm' } });
    }
    expect((screen.getByLabelText('Safe Z') as HTMLInputElement).value).toBe('5');
    expect(JSON.parse(localStorage.getItem('i2g-settings')!).safeZ).toBe(5);
    choose(new File(['fixture'], 'good.png', { type: 'image/png' }));
    await openInspector();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('dialog').textContent).not.toContain('4.999999999');
  });

  it('keeps the empty preview keyboard-accessible for browsing before a source is loaded', () => {
    render(<App />);
    const input = screen.getAllByLabelText('Choose image or SVG')[1];
    const click = vi.spyOn(input, 'click');
    fireEvent.keyDown(screen.getByRole('button', { name: /Toolpath preview/ }), { key: 'Enter' });
    expect(click).toHaveBeenCalledOnce();
  });

  it('keeps the completed job and inspector after a replacement image fails, with one error announcement', async () => {
    render(<App />);
    choose(new File(['fixture'], 'good.png', { type: 'image/png' }));
    await openInspector();
    const worker = TestWorker.instances[TestWorker.instances.length - 1];
    vi.mocked(decodeImageFile).mockRejectedValueOnce(new Error('Corrupt image fixture.'));
    choose(new File(['bad'], 'bad.png', { type: 'image/png' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Corrupt image fixture.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText('good.png')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Search G-code' })).toBeTruthy();
    expect(worker.terminate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search G-code' }), { target: { value: 'missing-command' } });
    expect(screen.getByText('No matching G-code lines').getAttribute('role')).toBe('status');
  });

  it('keeps editable text, its completed worker, and export available after a document import fails', async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('Source workflow'), { target: { value: 'document' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Editable plain text' }), { target: { value: 'Keep this text' } });
    await openInspector();
    const worker = TestWorker.instances[TestWorker.instances.length - 1];
    const file = new File(['bad'], 'bad.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(3) });
    choose(file, 'Choose DOCX or PDF');
    expect((await screen.findByRole('alert')).textContent).toContain('Corrupt document fixture.');
    expect((screen.getByRole('textbox', { name: 'Editable plain text' }) as HTMLTextAreaElement).value).toBe('Keep this text');
    expect(screen.getByRole('textbox', { name: 'Search G-code' })).toBeTruthy();
    expect(worker.terminate).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Download page 1' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('ignores a stale SVG read after the user switches workflows', async () => {
    let resolveRead!: (source: string) => void;
    vi.mocked(readSvgFile).mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve; }));
    render(<App />);
    choose(new File(['svg'], 'old.svg', { type: 'image/svg+xml' }));
    fireEvent.change(screen.getByLabelText('Source workflow'), { target: { value: 'document' } });
    await act(async () => resolveRead('malformed SVG that must never be parsed'));
    expect(screen.getByRole('textbox', { name: 'Editable plain text' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Waiting for text or document…')).toBeTruthy();
  });

  it('clears a failed clipboard alert and announces a successful retry', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<App />);
    choose(new File(['fixture'], 'good.png', { type: 'image/png' }));
    await openInspector();
    const copy = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      fireEvent.click(screen.getByRole('button', { name: /Accept warnings & Copy G-code/ }));
    };
    copy();
    expect((await screen.findByRole('alert')).textContent).toContain('could not copy');
    copy();
    await screen.findByText('G-code copied to the clipboard.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writeText).toHaveBeenCalledTimes(2);
  });
});

describe('Preview gestures and playback layout', () => {
  it('intercepts wheel gestures only over the preview and zooms in both directions', async () => {
    const { container } = render(<App />);
    choose(new File(['test'], 'photo.png', { type: 'image/png' }));
    await screen.findByText('G-code for this job is ready to generate on demand.');
    // Paper placement fits the viewport when the worker first returns a toolpath.
    fireEvent.click(screen.getByRole('button', { name: 'Original' }));
    const canvas = screen.getByRole('img', { name: /original preview/i });
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 600, 400));
    fireEvent.click(screen.getByRole('button', { name: 'Fit current preview' }));
    const zoom = () => Number(container.querySelector('.zoom-readout')?.textContent?.replace('%', ''));
    const initial = zoom();
    const wheel = (target: Element, deltaY: number, deltaMode: number = WheelEvent.DOM_DELTA_PIXEL) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, deltaMode, clientX: 170, clientY: 110 });
      fireEvent(target, event);
      return event.defaultPrevented;
    };

    // Small pixel deltas represent trackpad scrolling. Repeated events must accumulate.
    for (let count = 0; count < 4; count += 1) expect(wheel(canvas, 5)).toBe(true);
    await waitFor(() => expect(zoom()).toBeLessThan(initial));
    const zoomedOut = zoom();
    expect(wheel(canvas, -3, WheelEvent.DOM_DELTA_LINE)).toBe(true);
    await waitFor(() => expect(zoom()).toBeGreaterThan(zoomedOut));
    expect(wheel(screen.getByRole('link', { name: 'Guides' }), 100)).toBe(false);
    const beforeButton = zoom();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(zoom()).toBeGreaterThan(beforeButton));
    const afterButton = zoom();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    await waitFor(() => expect(zoom()).toBeLessThan(afterButton));
  });

  it('keeps drag-to-pan and places playback and safety below the editor', async () => {
    const { container } = render(<App />);
    const playback = screen.getByRole('region', { name: 'Playback' });
    const layout = screen.getByRole('main');
    const status = screen.getByRole('region', { name: 'Job status and safety' });
    expect(layout.nextElementSibling).toBe(playback);
    expect(playback.nextElementSibling).toBe(status);
    expect(playback.contains(screen.getByRole('slider', { name: 'Toolpath playback' }))).toBe(true);
    expect(playback.contains(screen.getByRole('button', { name: 'Travel' }))).toBe(true);

    choose(new File(['test'], 'photo.png', { type: 'image/png' }));
    const canvas = await screen.findByRole('img', { name: /preview.*viewport buttons/i }) as HTMLCanvasElement;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 600, 400));
    Object.defineProperty(canvas, 'setPointerCapture', { value: vi.fn(), configurable: true });
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame');
    fireEvent.pointerDown(canvas, { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, clientX: 160, clientY: 150 });
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(1);
    expect(canvas.classList.contains('is-panning')).toBe(true);
    requestFrame.mockClear();
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 190, clientY: 165 });
    expect(requestFrame).toHaveBeenCalled();
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 190, clientY: 165 });
    expect(container.querySelector('.is-panning')).toBeNull();
  });
});

describe('Paper setup and placement', () => {
  const edit = (label: string, value: string) => {
    const input = screen.getByLabelText(label);
    const numeric = input instanceof HTMLInputElement && input.type === 'number';
    if (numeric) fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
    if (numeric) fireEvent.blur(input);
  };
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const inputValue = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

  it('keeps legacy artwork dimensions when editing paper and switching into and out of text', async () => {
    localStorage.setItem('i2g-settings', JSON.stringify({ ...defaults, lockAspect: false, outputWidth: 72.25, outputHeight: 38, offsetX: 9, rotationDeg: 36 }));
    render(<App />);
    edit('Paper size', 'letter');
    edit('Orientation', 'landscape');
    edit('Source workflow', 'document');
    expect(JSON.parse(localStorage.getItem('i2g-settings')!)).toMatchObject({ outputWidth: 72.25, outputHeight: 38, offsetX: 9, rotationDeg: 36 });
    edit('Source workflow', 'artwork');
    choose(new File(['fixture'], 'paper.png', { type: 'image/png' }));
    await screen.findByText('paper.png');
    expect(inputValue('Width (mm)')).toBe('72.25');
    expect(inputValue('Height (mm)')).toBe('38');
    expect(inputValue('X Position (mm)')).toBe('9');
    expect(inputValue('Rotation (°)')).toBe('36');
  });

  it('applies named setup presets without dimensions and offers explicit position and rotation', async () => {
    render(<App />);
    choose(new File(['fixture'], 'preset.png', { type: 'image/png' }));
    await screen.findByText('preset.png');
    edit('Paper size', 'letter');
    edit('Orientation', 'landscape');
    edit('Output profile', 'pen');
    edit('X Position (mm)', '27');
    edit('Rotation (°)', '90');
    fireEvent.click(screen.getByText('Setup presets'));
    edit('Preset name', 'Letter plotter');
    click('Save current setup');
    edit('Paper size', 'a4');
    edit('Output profile', 'cnc');
    edit('Width (mm)', '52');
    edit('X Position (mm)', '8');
    edit('Rotation (°)', '12');
    await act(async () => { click('Apply preset'); });
    expect(inputValue('Paper size')).toBe('letter');
    expect(inputValue('Output profile')).toBe('pen');
    expect(inputValue('Width (mm)')).toBe('52');
    expect(inputValue('X Position (mm)')).toBe('8');
    expect(inputValue('Rotation (°)')).toBe('12');
    fireEvent.click(screen.getByLabelText('Apply drawing position, rotation, and aspect lock'));
    await act(async () => { click('Apply preset'); });
    expect(inputValue('X Position (mm)')).toBe('27');
    expect(inputValue('Rotation (°)')).toBe('90');
    await act(async () => { click('Undo paper placement'); });
    expect(inputValue('X Position (mm)')).toBe('8');
    edit('Preset name', 'Renamed');
    click('Rename preset');
    expect(screen.getByRole('option', { name: 'Renamed' })).toBeTruthy();
    click('Delete preset');
    click('Confirm delete');
    expect(screen.queryByRole('option', { name: 'Renamed' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('i2g-setup-presets-v1')!)).toEqual([]);
  });

  it('shows paper overflow in the legend while keeping machine-safe export available', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('Margins and paper position'));
    edit('Paper X (mm)', '200');
    choose(new File(['fixture'], 'margin.png', { type: 'image/png' }));
    await screen.findByText('Paper / margin overflow');
    expect(screen.queryByText('Machine-bound violation')).toBeNull();
    click('Download G-code');
    const confirm = await screen.findByRole('button', { name: /Accept warnings & Download G-code/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it('reports a missing machine profile before applying its saved setup', () => {
    localStorage.setItem('i2g-setup-presets-v1', JSON.stringify([{
      id: 'missing', name: 'Old machine', profileId: 'missing-profile',
      paper: {
        size: 'a4', orientation: 'portrait', customWidthMm: 210, customHeightMm: 297,
        leftMm: 15, rightMm: 15, topMm: 15, bottomMm: 15, xMm: 0, yMm: 0,
      },
      placement: { offsetXMm: 8, offsetYMm: 16, rotationDeg: 0, lockAspect: true },
    }]));
    render(<App />);
    fireEvent.click(screen.getByText('Setup presets'));
    edit('Saved setup', 'missing');
    expect(screen.getByText(/machine profile is missing/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Apply preset' }) as HTMLButtonElement).disabled).toBe(true);
    expect(inputValue('Output profile')).toBe('cnc');
  });

  it('previews a text fit before changing size, undoes it, and captures separate reflowed downloads', async () => {
    TestWorker.layOutText = true;
    const files: { filename: string; blob: Blob }[] = [];
    let blob: Blob;
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL(value: Blob) { blob = value; return 'blob:paper-placement-test'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push({ filename: this.download, blob });
    });
    render(<App />);
    edit('Output profile', 'pen');
    edit('Work area width', '85');
    edit('Work area height', '45');
    edit('Source workflow', 'document');
    edit('Editable plain text', `ALPHA BETA GAMMA DELTA${PAGE_BREAK}SECOND PAGE ZULU`);
    const fitButton = await screen.findByRole('button', { name: 'Fit to drawable area' });
    await waitFor(() => expect((fitButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(fitButton);
    expect(screen.getByText(/Proposed output.*% of current scale/)).toBeTruthy();
    expect(inputValue('Text size (mm)')).toBe('5');
    click('Apply text scaling');
    expect(Number(inputValue('Text size (mm)'))).toBeLessThan(5);
    click('Undo paper placement');
    expect(inputValue('Text size (mm)')).toBe('5');
    click('Reflow text to drawable area');
    expect(inputValue('Text size (mm)')).toBe('5');
    await screen.findByText(/Output page 1 of [2-9]/);
    const download = async (page: number) => {
      click(`Download page ${page}`);
      const confirm = await screen.findByRole('button', { name: 'Accept warnings & Download G-code' });
      await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(confirm);
      await waitFor(() => expect(files).toHaveLength(page));
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsText(files[page - 1].blob);
      });
    };
    const first = await download(1);
    click('Next');
    await screen.findByText(/Output page 2 of [2-9]/);
    const second = await download(2);
    expect(files.map(({ filename }) => filename)).toEqual(['typed-text-page-1-text.gcode', 'typed-text-page-2-text.gcode']);
    expect(first).toContain('; mode: text');
    expect(second).toMatch(/^G1 X.* Y/m);
    expect(first).not.toBe(second);
  });
});

it('collapses and reopens the workspace rails without changing the selected workflow', () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse workspace navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Text or document workflow' }));
  fireEvent.click(screen.getByRole('button', { name: 'Expand workspace navigation' }));
  expect((screen.getByLabelText('Source workflow') as HTMLSelectElement).value).toBe('document');
  const settings = screen.getByRole('button', { name: 'Collapse job settings' });
  fireEvent.click(settings);
  expect(screen.getByRole('button', { name: 'Expand job settings' }).getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Go to job settings' }));
  expect(screen.getByRole('button', { name: 'Collapse job settings' }).getAttribute('aria-expanded')).toBe('true');
});

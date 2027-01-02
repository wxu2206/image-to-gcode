import { buildPreflight } from '../core/exportReview';
import { defaults, profiles } from '../core/machine';
import { decodeImageFile, readImagePixels } from '../image/loadImage';
import { defaultTextLayout, type TextSource } from '../text/types';
import { parseSvgText } from '../vector/parseSvg';
import { isWorkerMessage } from '../workers/messages';
import type { ConversionMode, Move } from '../core/types';
import type { ToolpathStats } from '../core/gcode';

export const examples = [
  { id: 'photo', label: 'Photograph', name: 'Astronaut portrait', file: 'astronaut.webp', mode: 'grayscale', method: 'Grayscale engraving' },
  { id: 'raster', label: 'Black & white', name: 'Shapes and tones', file: 'shapes-and-tones.png', mode: 'contour', method: 'Raster outlines' },
  { id: 'svg', label: 'SVG', name: 'Curves and lines', file: 'curves-and-lines.svg', mode: 'vector', method: 'Native SVG paths' },
  { id: 'text', label: 'Text', name: 'Plot notes', file: 'plot-notes.txt', mode: 'text', method: 'Single-line writing' },
  { id: 'document', label: 'DOCX', name: 'Workshop notes', file: 'plot-notes.docx', mode: 'text', method: 'Extracted document text' },
] as const;

export type Example = typeof examples[number];
export type ExampleOutput = { moves: Move[]; code: string; stats: ToolpathStats; text?: string; height: number };
export const exampleProfile = profiles.find((profile) => profile.id === 'cnc') ?? profiles[0];

function extractNotes(data: ArrayBuffer, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../workers/document.worker.ts', import.meta.url), { type: 'module' });
    const close = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { close(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = () => { close(); reject(new Error('The document example could not be opened.')); };
    worker.onmessage = ({ data: message }) => {
      close();
      if (message.type === 'result' && typeof message.document?.text === 'string') resolve(message.document.text);
      else reject(new Error('The document example could not be read.'));
    };
    worker.postMessage({ type: 'extract', id: 1, kind: 'docx', data }, [data]);
  });
}

export async function runExample(example: Example, signal: AbortSignal, onProgress: (text: string) => void): Promise<ExampleOutput> {
  const response = await fetch(`/examples/${example.file}`, { signal });
  if (!response.ok) throw new Error('The original example could not be loaded.');
  const width = 100;
  let height = 80;
  let text: string | undefined;
  let source;
  let transfer: Transferable[] = [];
  const mode: ConversionMode = example.mode;
  if (mode === 'vector') {
    const document = parseSvgText(await response.text());
    height = width * document.height / document.width;
    source = { kind: 'vector', document };
  } else if (mode === 'text') {
    text = example.id === 'document' ? await extractNotes(await response.arrayBuffer(), signal) : await response.text();
    const document: TextSource = {
      text, page: 0, layout: { ...defaultTextLayout, pageWidthMm: width, pageHeightMm: height, fontSizeMm: 5 },
    };
    source = { kind: 'text', document };
  } else {
    const blob = await response.blob();
    const file = new File([blob], example.file, { type: blob.type });
    const image = await decodeImageFile(file);
    try {
      const pixels = readImagePixels(image);
      const data = new Uint8ClampedArray(pixels.data).buffer;
      height = width * pixels.height / pixels.width;
      source = { kind: 'raster', pixels: { width: pixels.width, height: pixels.height, data } };
      transfer = [data];
    } finally {
      image.removeAttribute('src');
    }
  }
  signal.throwIfAborted();
  const settings = {
    ...defaults, workWidth: 120, workHeight: 120, outputWidth: width, outputHeight: height,
    toolpathDetail: .6, lineSpacing: 1.2, offsetX: 0, offsetY: 0,
  };
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/toolpath.worker.ts', import.meta.url), { type: 'module' });
    let moves: Move[] | undefined;
    let code: string | undefined;
    let stats: ToolpathStats | undefined;
    const close = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { close(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    const fail = (message: string) => { close(); reject(new Error(message)); };
    worker.onerror = () => fail('The example worker stopped unexpectedly.');
    worker.onmessage = ({ data: message }) => {
      if (!isWorkerMessage(message)) { fail('The example worker returned an invalid result.'); return; }
      if (message.type === 'error') { fail(message.message); return; }
      if (message.type === 'progress') onProgress(message.label);
      if (message.type === 'result') {
        const review = buildPreflight({
          settings, profile: exampleProfile, stats: message.stats,
          pathCount: message.timings.pathCount, warnings: message.warnings, placementPending: false, current: true,
        });
        const blocked = review.checks.find((check) => check.severity === 'blocking');
        if (blocked) {
          fail(blocked.message ?? blocked.title);
          return;
        }
        stats = message.stats;
        worker.postMessage({ type: 'prepare-preview', id: 1, requestId: 1, quality: 'full' });
        worker.postMessage({ type: 'serialize-gcode', id: 1, requestId: 2, outputKey: example.id, profile: exampleProfile });
      }
      if (message.type === 'preview-result') moves = message.moves;
      if (message.type === 'gcode-result') code = message.code;
      if (moves && code && stats) {
        close();
        resolve({ moves, code, stats, text, height });
      }
    };
    worker.postMessage({ type: 'run', id: 1, source, mode, settings, profile: exampleProfile }, transfer);
  });
}

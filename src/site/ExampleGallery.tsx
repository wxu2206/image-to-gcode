import { useEffect, useMemo, useRef, useState } from 'react';
import { Clipboard, Code2, Download, FileText } from 'lucide-react';
import { examples, exampleProfile, runExample, type Example, type ExampleOutput } from './examples';
import { defaults } from '../core/machine';

function SamplePreview({ output }: { output: ExampleOutput }) {
  const drawing = useMemo(() => output.moves.filter((move) => move.working && !move.zOnly).map(({ from, to }) =>
    `M${from.x.toFixed(2)} ${(output.height - from.y).toFixed(2)}L${to.x.toFixed(2)} ${(output.height - to.y).toFixed(2)}`,
  ).join(''), [output]);
  return <svg role="img" aria-label="Working moves from the generated toolpath" viewBox={`-6 -6 112 ${output.height + 12}`}>
    <path d={drawing} fill="none" stroke="currentColor" strokeWidth=".34" />
  </svg>;
}

export default function ExampleGallery() {
  const [active, setActive] = useState<Example>(examples[0]);
  const [output, setOutput] = useState<ExampleOutput | null>(null);
  const [status, setStatus] = useState('Loading example…');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [inspecting, setInspecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const cache = useRef(new Map<string, ExampleOutput>());

  useEffect(() => {
    if (cache.current.has(active.id)) return;
    const controller = new AbortController();
    void runExample(active, controller.signal, setStatus).then((result) => {
      if (controller.signal.aborted) return;
      cache.current.set(active.id, result);
      setOutput(result);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The example failed to load.');
    });
    return () => controller.abort();
  }, [active, retry]);

  function select(example: Example) {
    if (example === active) return;
    setOutput(cache.current.get(example.id) ?? null);
    setStatus('Loading example…');
    setInspecting(false);
    setError('');
    setFeedback('');
    setActive(example);
  }

  const copy = async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output.code);
      setFeedback('G-code copied.');
    } catch { setFeedback('Copy unavailable. Select the code in the inspector.'); }
  };
  const download = () => {
    if (!output) return;
    const url = URL.createObjectURL(new Blob([output.code], { type: 'text/x-gcode' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${active.id}-example.gcode`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback('Example download started.');
  };

  return <div className="gallery-shell">
    <div className="gallery-header">
      <h3>{active.name}</h3>
      <div className="segmented gallery-options" role="group" aria-label="Conversion examples">
        {examples.map((example) => <button key={example.id} type="button" aria-pressed={active === example} onClick={() => select(example)}>{example.label}</button>)}
      </div>
    </div>
    <div className="gallery-pair">
      <div className="gallery-pane">
        <h4>Original input</h4>
        <div className="gallery-preview source-preview">
          {active.mode !== 'text' ? <img src={`/examples/${active.file}`} alt={active.name} loading="lazy" /> : output?.text ? <pre>{output.text}</pre> : <FileText size={42} aria-hidden="true" />}
        </div>
      </div>
      <div className="gallery-pane">
        <h4>Working toolpath</h4>
        <div className="gallery-preview path-preview" aria-busy={!output && !error}>
          {output ? <SamplePreview output={output} /> : error ? <div className="gallery-status" role="alert"><p>{error}</p><button type="button" onClick={() => { setError(''); setRetry((n) => n + 1); }}>Try again</button></div> :
            <div className="gallery-status" role="status"><div className="skeleton-lines" aria-hidden="true" />{status}</div>}
        </div>
      </div>
    </div>
    <div className="gallery-info">
      <p><strong>{active.method}</strong><br />{exampleProfile.name} · millimetres · 120 × 120 mm work area · {defaults.feed} mm/min feed</p>
      <p className="sample-warning">Example settings only. Inspect the output before using it with a machine.</p>
    </div>
    <div className="gallery-actions">
      <a href={`/examples/${active.file}`} download>Download source</a>
      <button type="button" disabled={!output} aria-expanded={inspecting} aria-controls="example-code" onClick={() => setInspecting((value) => !value)}><Code2 size={16} /> {inspecting ? 'Hide G-code' : 'Inspect G-code'}</button>
      <button type="button" disabled={!output} onClick={() => void copy()}><Clipboard size={16} /> Copy</button>
      <button type="button" disabled={!output} onClick={download}><Download size={16} /> Download G-code</button>
    </div>
    <pre className="example-code" id="example-code" aria-label="Example G-code" tabIndex={0} hidden={!inspecting}>{output?.code}</pre>
    {feedback && <p className="gallery-feedback" role="status">{feedback}</p>}
  </div>;
}

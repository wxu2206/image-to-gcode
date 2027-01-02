import { useEffect, useRef, useState } from 'react';

const holdMs = 720;

export function HoldConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | undefined>();
  const stop = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return <div className="delete-confirmation" role="group" aria-label="Delete saved preset" onKeyDown={(event) => { if (event.key === 'Escape') { stop(); onCancel(); } }}>
    <p>This deletes the saved preset. Hold to delete, or choose Confirm delete.</p>
    <div className="placement-actions">
      <button className="hold-delete" type="button" data-holding={holding} onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        window.clearTimeout(timer.current);
        event.currentTarget.setPointerCapture(event.pointerId);
        setHolding(true);
        timer.current = window.setTimeout(() => { stop(); onConfirm(); }, holdMs);
      }} onPointerMove={(event) => {
        if (timer.current === undefined) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) stop();
      }} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} onBlur={stop}
      onClick={(event) => { if (event.detail === 0) onConfirm(); }}>
        <span>Hold to delete</span>
      </button>
      <button type="button" onClick={onConfirm}>Confirm delete</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </div>
  </div>;
}

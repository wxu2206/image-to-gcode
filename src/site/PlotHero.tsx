import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Cable, ScanLine } from 'lucide-react';

const vertex = `attribute vec2 point;
uniform vec2 tilt;
uniform float aspect;
void main() {
  vec2 p = point + vec2(point.y * tilt.x, point.x * tilt.y);
  gl_Position = vec4(p.x * min(1.0, 1.65/aspect), p.y * min(1.0, aspect/1.65), 0., 1.);
}`;
const fragment = `precision mediump float;
uniform vec4 ink;
void main() { gl_FragColor = ink; }`;
const rows = 43;
const steps = 105;
const points = new Float32Array(rows * steps * 2);

for (let row = 0; row < rows; row += 1) {
  const y = 2 * row / (rows - 1) - 1;
  for (let step = 0; step < steps; step += 1) {
    const x = 2 * step / (steps - 1) - 1;
    const wave = .61 * Math.exp(-5 * ((x + .27) ** 2 + (y - .14) ** 2))
      + .44 * Math.exp(-8 * ((x - .47) ** 2 + (y + .37) ** 2))
      + .08 * Math.sin(13 * x + 8 * y) * Math.cos(4 * y);
    const index = (row * steps + step) * 2;
    points[index] = x * .73 + y * .22;
    points[index + 1] = y * .46 - x * .16 + wave * .94 - .12;
  }
}

export function PlotHero() {
  const graphic = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<'source' | 'path'>('path');

  useEffect(() => {
    const canvas = graphic.current;
    if (!canvas || mode !== 'path') return;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false, powerPreference: 'low-power' });
    if (!gl) return;
    const program = gl.createProgram();
    const buffer = gl.createBuffer();
    if (!program || !buffer) return;
    for (const [kind, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) return;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      return;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'point');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const tilt = gl.getUniformLocation(program, 'tilt');
    const ink = gl.getUniformLocation(program, 'ink');
    const aspect = gl.getUniformLocation(program, 'aspect');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let visible = false;
    let offsetX = 0;
    let offsetY = 0;
    let aimX = 0;
    let aimY = 0;
    let previousFrame = 0;
    let revealedAt: number | null = null;

    function draw(now: number) {
      frame = 0;
      if (!visible || document.hidden || !canvas || !gl || gl.isContextLost()) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(devicePixelRatio, 1.6, 1250 / width, 800 / height);
      const pixelsWide = Math.round(width * ratio);
      const pixelsHigh = Math.round(height * ratio);
      if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
        canvas.width = pixelsWide;
        canvas.height = pixelsHigh;
      }
      gl.viewport(0, 0, pixelsWide, pixelsHigh);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const reducedMotion = motion.matches;
      const seconds = Math.min(now - previousFrame, 32) / 1000;
      previousFrame = now;
      const follow = 1 - Math.exp(-18 * seconds);
      const targetX = reducedMotion ? 0 : aimX;
      const targetY = reducedMotion ? 0 : aimY;
      const shiftX = targetX - offsetX;
      const shiftY = targetY - offsetY;
      const tilting = !reducedMotion && Math.hypot(shiftX, shiftY) > .0005;
      offsetX = tilting ? offsetX + shiftX * follow : targetX;
      offsetY = tilting ? offsetY + shiftY * follow : targetY;
      gl.uniform2f(tilt, offsetX, offsetY);
      gl.uniform1f(aspect, width / height);
      const shade = document.documentElement.dataset.theme === 'dark' ? .95 : .09;
      revealedAt ??= now;
      const progress = reducedMotion ? 1 : Math.min(1, (now - revealedAt) / 780);
      const frontier = 4 + rows * progress * (2 - progress);
      for (let row = 0; row < rows && row < frontier; row += 1) {
        const coverage = Math.min(1, (frontier - row) / 4);
        gl.uniform4f(ink, shade, shade, shade, coverage * (.40 + .44 * row / rows));
        gl.drawArrays(gl.LINE_STRIP, row * steps, steps);
      }
      canvas.dataset.ready = 'true';
      if (progress < 1 || tilting) schedule();
    }
    function schedule() {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(draw);
    }
    const resize = new ResizeObserver(schedule);
    const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); });
    const pointer = (event: PointerEvent) => {
      if (motion.matches || event.pointerType === 'touch') return;
      const rect = canvas.getBoundingClientRect();
      aimX = ((event.clientX - rect.left) / rect.width - .5) * .14;
      aimY = ((event.clientY - rect.top) / rect.height - .5) * .12;
      schedule();
    };
    const reset = () => { aimX = 0; aimY = 0; schedule(); };
    const lost = () => { delete canvas.dataset.ready; };
    canvas.addEventListener('pointermove', pointer);
    canvas.addEventListener('pointerleave', reset);
    canvas.addEventListener('webglcontextlost', lost);
    window.addEventListener('app-theme-change', schedule);
    document.addEventListener('visibilitychange', schedule);
    motion.addEventListener('change', reset);
    resize.observe(canvas);
    visibility.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      canvas.removeEventListener('pointermove', pointer);
      canvas.removeEventListener('pointerleave', reset);
      canvas.removeEventListener('webglcontextlost', lost);
      window.removeEventListener('app-theme-change', schedule);
      document.removeEventListener('visibilitychange', schedule);
      motion.removeEventListener('change', reset);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [mode]);

  return <div className="plot-frame">
    <div className="plot-bar"><span><ScanLine size={15} /> Conversion study</span>
      <div className="segmented" aria-label="Hero view" role="group">
        <button type="button" aria-pressed={mode === 'source'} onClick={() => setMode('source')}>Source</button>
        <button type="button" aria-pressed={mode === 'path'} onClick={() => setMode('path')}>Toolpath</button>
      </div>
    </div>
    <div className="plot-stage">
      {mode === 'path' ? <>
        <svg className="plot-fallback" viewBox="-1 -0.7 2 1.4" aria-hidden="true">
          {Array.from({ length: rows }, (_, row) => {
            const path = Array.from({ length: steps }, (_, step) => {
              const i = (row * steps + step) * 2;
              return `${points[i].toFixed(3)} ${(-points[i + 1]).toFixed(3)}`;
            }).join(' ');
            return <polyline key={row} points={path} />;
          })}
        </svg>
        <canvas ref={graphic} role="img" aria-label="Illustrated scanlines following a relief surface" />
      </> : <div className="source-study" role="img" aria-label="Illustrated grayscale relief with two peaks" />}
      <span className="plot-axis x" aria-hidden="true">X</span><span className="plot-axis y" aria-hidden="true">Y</span>
    </div>
    <div className="plot-bar plot-caption"><span><Cable size={15} /> Image → scanlines</span><a href="#examples">Try real examples <ArrowRight size={15} /></a></div>
  </div>;
}

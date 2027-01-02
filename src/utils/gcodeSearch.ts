/** Return a bounded window beginning at the first case-insensitive match. */
export function visibleGcodeLines(code: string, search: string) {
  if (!search) {
    const lines = code.split('\n', 2_000);
    if (lines[lines.length - 1] === '') lines.pop();
    return { lines, start: 1, summary: `Showing ${lines.length.toLocaleString()} lines from the start` };
  }
  const needle = search.toLowerCase();
  let lineNumber = 1;
  let offset = 0;
  let startOffset = -1;
  while (offset <= code.length) {
    const nextBreak = code.indexOf('\n', offset);
    const lineEnd = nextBreak === -1 ? code.length : nextBreak;
    if (code.slice(offset, lineEnd).toLowerCase().includes(needle)) {
      startOffset = offset;
      break;
    }
    if (nextBreak === -1) break;
    offset = nextBreak + 1;
    lineNumber += 1;
  }
  if (startOffset < 0) return { lines: [] as string[], start: 1, summary: 'No matching G-code lines' };
  const lines = code.slice(startOffset).split('\n', 200);
  if (lines[lines.length - 1] === '') lines.pop();
  return {
    lines,
    start: lineNumber,
    summary: `Showing ${lines.length.toLocaleString()} lines from the match (starting at line ${lineNumber.toLocaleString()})`,
  };
}

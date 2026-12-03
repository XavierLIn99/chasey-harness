import { memo, useMemo, type ReactNode } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { mathParts } from '../text/math';

type Interval = { start: number; end: number };
export const MathText = memo(function MathText({ text, ranges = [] }: { text: string; ranges?: Interval[] }) {
  const parts = useMemo(() => mathParts(text).map(part => {
    if (part.tex === undefined || part.tex.length > 20000) return part;
    try {
      return { ...part, html: katex.renderToString(part.tex, {
        displayMode: part.display, throwOnError: true, trust: false,
        strict: 'ignore', maxExpand: 1000, maxSize: 20,
      }) };
    } catch { return part; } // Invalid/unsupported TeX stays readable and copyable.
  }), [text]);
  const highlighted = (start: number, end: number) => ranges.some(r => r.start < end && r.end > start);
  const output: ReactNode[] = [];
  for (const part of parts) {
    if ('html' in part) {
      output.push(<span key={part.start} data-bb-source={part.source}
        className={`math-formula ${part.display ? 'math-display' : ''} ${highlighted(part.start, part.end) ? 'math-highlight' : ''}`}
        dangerouslySetInnerHTML={{ __html: part.html! }} />);
    } else {
      const points = [...new Set([part.start, part.end, ...ranges.flatMap(r => [r.start, r.end])
        .filter(p => p > part.start && p < part.end)])].sort((a, b) => a - b);
      for (let i = 1; i < points.length; i++) {
        const start = points[i - 1], end = points[i];
        const value = text.slice(start, end);
        output.push(highlighted(start, end) ? <mark key={start}>{value}</mark> : value);
      }
    }
  }
  return <>{output}</>;
});

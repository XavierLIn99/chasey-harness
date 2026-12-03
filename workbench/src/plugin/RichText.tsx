import { Fragment, type ReactNode } from "react";
import { MathText } from "../ui/MathText";
import { mathParts } from "../text/math";

type Interval = { start: number; end: number };
type Props = { text: string; ranges?: Interval[] };
const safeLink = (url: string) => /^(https?:\/\/|mailto:)/i.test(url) ? url : undefined;

/** Small, source-preserving Markdown view. Never executes HTML or fetches images. */
export function RichText({ text, ranges = [] }: Props) {
  const literal = (value: string, start: number, atomic = false, child?: ReactNode) => {
    const end = start + value.length;
    const highlighted = ranges.some((r) => r.start < end && r.end > start);
    const points = [...new Set([start, end, ...ranges.flatMap((r) => [r.start, r.end])
      .filter((point) => point > start && point < end)])].sort((a, b) => a - b);
    const content = child ?? points.slice(1).map((stop, i) => {
      const from = points[i], part = value.slice(from - start, stop - start);
      return ranges.some((r) => r.start < stop && r.end > from) ? <mark key={from}>{part}</mark> : part;
    });
    return <span key={`${start}:${end}`} data-source-start={start} data-source-end={end}
      data-source-mode={atomic ? "atomic" : "literal"}>
      {atomic && highlighted ? <mark>{content}</mark> : content}
    </span>;
  };

  const inline = (source: string, base: number, depth = 0): ReactNode[] => {
    if (depth > 12) return [literal(source, base)];
    const math = new Map(mathParts(source).filter((part) => part.tex !== undefined).map((part) => [part.start, part]));
    const result: ReactNode[] = [];
    let plain = 0;
    const flush = (end: number) => {
      if (end > plain) result.push(literal(source.slice(plain, end), base + plain));
    };
    for (let i = 0; i < source.length;) {
      const formula = math.get(i);
      if (formula) {
        flush(i);
        result.push(literal(formula.source, base + i, true, <MathText text={formula.source} />));
        i = formula.end; plain = i; continue;
      }
      // Conventional single-dollar LaTeX; reject whitespace boundaries/currency-like pairs.
      if (source[i] === "$" && source[i - 1] !== "\\") {
        const match = source.slice(i).match(/^\$([^\s$](?:[^$\n]*[^\s$])?)\$/);
        if (match && !/^\d[\d.,]*$/.test(match[1])) {
          flush(i);
          result.push(literal(match[0], base + i, true, <MathText text={`\\(${match[1]}\\)`} />));
          i += match[0].length; plain = i; continue;
        }
      }
      const code = source.slice(i).match(/^(`+)([^\n]*?)\1(?!`)/);
      if (source[i] === "`" && code) {
        flush(i);
        result.push(<code key={base + i}>{literal(code[2], base + i + code[1].length)}</code>);
        i += code[0].length; plain = i; continue;
      }
      const link = source.slice(i).match(/^(!?)\[([^\]\n]+)\]\(([^\s)]+)(?:\s+"[^"\n]*")?\)/);
      if (link) {
        flush(i);
        const label = inline(link[2], base + i + link[1].length + 1, depth + 1);
        const href = safeLink(link[3]);
        result.push(link[1]
          ? <span key={base + i} title="图片未由官方接口提供；不自动请求远程图片">{label}（图片链接）</span>
          : href ? <a key={base + i} href={href} target="_blank" rel="noreferrer noopener">{label}</a>
            : <Fragment key={base + i}>{label}</Fragment>);
        i += link[0].length; plain = i; continue;
      }
      const marker = ["**", "__", "~~", "*", "_"].find((m) => source.startsWith(m, i));
      if (marker && source[i - 1] !== "\\") {
        const end = source.indexOf(marker, i + marker.length);
        if (end > i + marker.length) {
          flush(i);
          const content = inline(source.slice(i + marker.length, end), base + i + marker.length, depth + 1);
          result.push(marker === "~~" ? <del key={base + i}>{content}</del>
            : marker.length === 2 ? <strong key={base + i}>{content}</strong>
              : <em key={base + i}>{content}</em>);
          i = end + marker.length; plain = i; continue;
        }
      }
      i++;
    }
    flush(source.length);
    return result;
  };

  const lines = [...text.matchAll(/[^\n]*(?:\n|$)/g)].filter((m) => m[0]).map((match) => ({
    raw: match[0], value: match[0].replace(/\r?\n$/, ""), start: match.index!,
  }));
  const output: ReactNode[] = [];
  const structural = (value: string) => /^(?:\s*$|\s*(`{3,}|~{3,})|#{1,6}\s|\s*>\s?|\s*(?:[-+*]|\d+[.)])\s|\s*(?:\\\[|\$\$))/.test(value);
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.value.trim()) { i++; continue; }
    const fence = line.value.match(/^\s*(`{3,}|~{3,})([\w-]*)\s*$/);
    if (fence) {
      const first = ++i;
      while (i < lines.length && !lines[i].value.trim().startsWith(fence[1])) i++;
      const start = lines[first]?.start ?? line.start + line.raw.length;
      const end = lines[i]?.start ?? text.length;
      output.push(<pre key={line.start}><code className={fence[2] ? `language-${fence[2]}` : undefined}>
        {literal(text.slice(start, end), start)}
      </code></pre>);
      if (i < lines.length) i++;
      continue;
    }
    const mathOpen = line.value.trimStart().startsWith("\\[") ? "\\[" : line.value.trimStart().startsWith("$$") ? "$$" : null;
    if (mathOpen) {
      const close = mathOpen === "\\[" ? "\\]" : "$$";
      const start = line.start + line.value.indexOf(mathOpen);
      const end = text.indexOf(close, start + mathOpen.length);
      if (end >= 0) {
        const source = text.slice(start, end + close.length);
        output.push(<div className="rich-display-math" key={start}>{literal(source, start, true, <MathText text={source} />)}</div>);
        while (i < lines.length && lines[i].start < end + close.length) i++;
        const nextLine = i < lines.length ? lines[i].start : text.length;
        const tailStart = end + close.length;
        const tail = text.slice(tailStart, nextLine).replace(/\r?\n$/, "");
        if (tail.trim()) output.push(<p key={tailStart}>{inline(tail, tailStart)}</p>);
        continue;
      }
    }
    const heading = line.value.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const content = inline(heading[2], line.start + line.value.indexOf(heading[2]));
      const props = { key: line.start, children: content };
      output.push(heading[1].length === 1 ? <h1 {...props} /> : heading[1].length === 2 ? <h2 {...props} /> : <h3 {...props} />);
      i++; continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line.value)) {
      output.push(<hr key={line.start} />); i++; continue;
    }
    if (/^\s*>/.test(line.value)) {
      const paragraphs: ReactNode[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i].value)) {
        const item = lines[i++], prefix = item.value.match(/^\s*>\s?/)![0];
        paragraphs.push(<p key={item.start}>{inline(item.value.slice(prefix.length), item.start + prefix.length)}</p>);
      }
      output.push(<blockquote key={line.start}>{paragraphs}</blockquote>); continue;
    }
    const list = line.value.match(/^\s*([-+*]|\d+[.)])\s+(.+)$/);
    if (list) {
      const renderList = (indent: number): ReactNode => {
        const first = lines[i];
        const initial = first.value.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/)!;
        const ordered = /^\d/.test(initial[2]);
        const items: ReactNode[] = [];
        while (i < lines.length) {
          const item = lines[i], match = item.value.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
          if (!match || match[1].length !== indent || /^\d/.test(match[2]) !== ordered) break;
          const offset = item.start + item.value.indexOf(match[3], match[1].length + match[2].length);
          i++;
          const children: ReactNode[] = [];
          while (i < lines.length) {
            const nested = lines[i].value.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
            if (!nested || nested[1].length <= indent) break;
            children.push(renderList(nested[1].length));
          }
          items.push(<li key={item.start}>{inline(match[3], offset)}{children}</li>);
        }
        return ordered ? <ol key={first.start} start={parseInt(initial[2])}>{items}</ol> : <ul key={first.start}>{items}</ul>;
      };
      output.push(renderList(line.value.match(/^\s*/)![0].length));
      continue;
    }
    if (line.value.includes('|') && lines[i + 1] && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1].value)) {
      const cells = (item: typeof line, heading: boolean) => {
        const start = item.value.indexOf('|') === 0 ? 1 : 0;
        const end = item.value.endsWith('|') ? item.value.length - 1 : item.value.length;
        let cursor = start;
        return item.value.slice(start, end).split('|').map((part) => {
          const raw = part.trim(), at = item.start + cursor + (raw ? part.indexOf(raw) : 0);
          cursor += part.length + 1;
          return heading ? <th key={at}>{inline(raw, at)}</th> : <td key={at}>{inline(raw, at)}</td>;
        });
      };
      const headers = cells(line, true), rows: ReactNode[] = [];
      i += 2;
      while (i < lines.length && lines[i].value.includes('|') && lines[i].value.trim()) {
        const row = lines[i++]; rows.push(<tr key={row.start}>{cells(row, false)}</tr>);
      }
      output.push(<table key={line.start}><thead><tr>{headers}</tr></thead><tbody>{rows}</tbody></table>);
      continue;
    }
    const start = line.start;
    i++;
    while (i < lines.length && !structural(lines[i].value)) i++;
    const end = i < lines.length ? lines[i].start : text.length;
    output.push(<p key={start}>{inline(text.slice(start, end).replace(/\n$/, ""), start)}</p>);
  }
  return <div className="chasey-rich-text">{output}</div>;
}

/** Map only renderer-owned text to canonical Markdown offsets, never to guessed matches. */
export function selectionOffsets(root: HTMLElement, range: Range, text: string): Interval | null {
  if (range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const point = (node: Node, offset: number, end: boolean): number | null => {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
    let owner = element?.closest<HTMLElement>("[data-source-start][data-source-end]");
    // A browser can place selection endpoints between elements (not in text).
    // Resolve only that exact boundary's child, with no text searching.
    if (!owner && node.nodeType === Node.ELEMENT_NODE) {
      const child = node.childNodes[offset - Number(end)];
      if (child?.nodeType === Node.ELEMENT_NODE) {
        const candidate = child as HTMLElement;
        const spans = candidate.matches('[data-source-start][data-source-end]') ? [candidate]
          : [...candidate.querySelectorAll<HTMLElement>('[data-source-start][data-source-end]')];
        owner = end ? spans.at(-1) : spans[0];
        if (owner && root.contains(owner)) return Number(end ? owner.dataset.sourceEnd : owner.dataset.sourceStart);
      }
    }
    if (!owner || !root.contains(owner)) return null;
    const start = Number(owner.dataset.sourceStart), stop = Number(owner.dataset.sourceEnd);
    if (!Number.isInteger(start) || !Number.isInteger(stop) || start < 0 || stop > text.length) return null;
    if (owner.dataset.sourceMode === "atomic") return end ? stop : start;
    // Every literal's DOM text must still match its canonical source.
    if (owner.textContent !== text.slice(start, stop)) return null;
    try {
      const prefix = document.createRange();
      prefix.selectNodeContents(owner); prefix.setEnd(node, offset);
      return start + prefix.toString().length;
    } catch { return null; }
  };
  const start = point(range.startContainer, range.startOffset, false);
  const end = point(range.endContainer, range.endOffset, true);
  return start !== null && end !== null && end > start ? { start, end } : null;
}

/** Inverse of selectionOffsets, with no nearest-text or first-match fallback. */
export function sourceRangeToDOM(root: HTMLElement, start: number, end: number): Range | null {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
  const spans = [...root.querySelectorAll<HTMLElement>('[data-source-start][data-source-end]')];
  const first = spans.find((span) => Number(span.dataset.sourceStart) <= start && Number(span.dataset.sourceEnd) > start);
  const last = [...spans].reverse().find((span) => Number(span.dataset.sourceStart) < end && Number(span.dataset.sourceEnd) >= end);
  if (!first || !last) return null;
  const locate = (span: HTMLElement, at: number, isEnd: boolean): { node: Node; offset: number } | null => {
    if (span.dataset.sourceMode === 'atomic') {
      const parent = span.parentNode;
      if (!parent) return null;
      return { node: parent, offset: [...parent.childNodes].indexOf(span) + Number(isEnd) };
    }
    let remaining = at - Number(span.dataset.sourceStart);
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const length = node.textContent?.length || 0;
      if (remaining <= length) return { node, offset: remaining };
      remaining -= length;
    }
    return null;
  };
  const from = locate(first, start, false), to = locate(last, end, true);
  if (!from || !to) return null;
  const range = document.createRange();
  try {
    range.setStart(from.node, from.offset); range.setEnd(to.node, to.offset);
    return range;
  } catch { return null; }
}

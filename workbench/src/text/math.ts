export type MathPart = {
  start: number;
  end: number;
  source: string;
  tex?: string;
  display?: boolean;
};
const escaped = (text: string, at: number) => {
  let count = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
};
const greek: Record<string, string> = {
  α: "alpha",
  β: "beta",
  γ: "gamma",
  δ: "delta",
  ε: "epsilon",
  θ: "theta",
  κ: "kappa",
  λ: "lambda",
  μ: "mu",
  ν: "nu",
  π: "pi",
  ρ: "rho",
  σ: "sigma",
  τ: "tau",
  φ: "phi",
  χ: "chi",
  ψ: "psi",
  ω: "omega",
  Γ: "Gamma",
  Δ: "Delta",
  Θ: "Theta",
  Λ: "Lambda",
  Ξ: "Xi",
  Π: "Pi",
  Σ: "Sigma",
  Φ: "Phi",
  Ψ: "Psi",
  Ω: "Omega",
};
const scripts: Record<string, string> = Object.fromEntries([
  ...[..."₀₁₂₃₄₅₆₇₈₉"].map((c, i) => [c, String(i)]),
  ...[..."⁰¹²³⁴⁵⁶⁷⁸⁹"].map((c, i) => [c, String(i)]),
]);
/** Conservative display-only normalization of isolated indexed variables.
 * The exact source and offsets remain unchanged for copying and quote anchors. */
function bareVariable(text: string, at: number) {
  if (at > 0 && /[A-Za-z0-9_\\/α-ωΑ-Ω]/.test(text[at - 1])) return;
  const match = text
    .slice(at)
    .match(
      /^[A-Za-zα-ωΑ-Ω](?:(?:[_^](?:\{[A-Za-z0-9α-ωΑ-Ω+−-]{1,16}\}|[A-Za-z0-9α-ωΑ-Ω]))|[₀-₉⁰¹²³⁴⁵⁶⁷⁸⁹]+){1,2}/u,
    );
  if (!match) return;
  const source = match[0];
  const rest = text.slice(at + source.length);
  if (/^[A-Za-z0-9_α-ωΑ-Ω]|^\.[A-Za-z]/.test(rest)) return;
  const word = text.slice(0, at).split(/\s/).pop() || "";
  if (word.includes("://") || word.includes("@")) return;
  const tex = source
    .replace(/[α-ωΑ-Ω]/g, (c) => (greek[c] ? `\\${greek[c]} ` : c))
    .replace(
      /[₀-₉]+/g,
      (chars) => `_{${[...chars].map((c) => scripts[c]).join("")}}`,
    )
    .replace(
      /[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g,
      (chars) => `^{${[...chars].map((c) => scripts[c]).join("")}}`,
    );
  return { source, tex };
}
/** Recognize explicit equations and isolated indexed variables; code, currency,
 * file names and incomplete streaming equations remain literal. */
export function mathParts(text: string): MathPart[] {
  const parts: MathPart[] = [];
  let plain = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] === "`" && !escaped(text, i)) {
      const ticks = text.slice(i).match(/^`+/)![0];
      const close = text.indexOf(ticks, i + ticks.length);
      i = close < 0 ? text.length : close + ticks.length;
      continue;
    }
    const open = ["\\[", "\\(", "$$"].find(
      (delimiter) => text.startsWith(delimiter, i) && !escaped(text, i),
    );
    if (!open) {
      const variable = bareVariable(text, i);
      if (!variable) {
        i++;
        continue;
      }
      if (i > plain)
        parts.push({ start: plain, end: i, source: text.slice(plain, i) });
      const end = i + variable.source.length;
      parts.push({ start: i, end, ...variable, display: false });
      plain = end;
      i = end;
      continue;
    }
    const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" : "$$";
    let stop = text.indexOf(close, i + open.length);
    while (stop >= 0 && escaped(text, stop))
      stop = text.indexOf(close, stop + close.length);
    if (stop < 0) {
      i = text.length;
      continue;
    }
    const end = stop + close.length;
    if (i > plain)
      parts.push({ start: plain, end: i, source: text.slice(plain, i) });
    parts.push({
      start: i,
      end,
      source: text.slice(i, end),
      tex: text.slice(i + open.length, stop),
      display: open !== "\\(",
    });
    plain = end;
    i = end;
  }
  if (plain < text.length)
    parts.push({ start: plain, end: text.length, source: text.slice(plain) });
  return parts;
}

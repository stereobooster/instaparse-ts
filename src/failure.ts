import { Failure } from "./types.js";
import { charRangeToStr, regexpToStr } from "./print.js";

export function indexToLineColumn(
  index: number,
  text: string,
): { line: number; column: number } {
  let line = 1;
  let col = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, column: col };
}

export function getLine(n: number, text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (n < 1 || n > lines.length) return "";
  return lines[n - 1];
}

export function marker(text: string | undefined, n: number): string {
  if (!text || !Number.isInteger(n)) return "";
  if (n <= 1) return "^";
  const markerText = text.replace(/[^\s]/g, " ");
  return markerText.substring(0, n - 1) + "^";
}

export function augmentFailure(
  failure: Failure,
  text: string,
): Failure {
  const lc = indexToLineColumn(failure.index, text);
  failure.line = lc.line;
  failure.column = lc.column;
  failure.text = getLine(lc.line, text);
  return failure;
}

function printReason(r: unknown): string {
  if (r && typeof r === "object") {
    if ("NOT" in r) {
      return "NOT " + (r as { NOT: string }).NOT;
    }
    if ("char-range" in (r as Record<string, unknown>)) {
      const cr = r as { lo: number; hi: number };
      return charRangeToStr(cr.lo, cr.hi);
    }
    if (r instanceof RegExp) {
      return regexpToStr(r);
    }
  }
  if (typeof r === "string") {
    return JSON.stringify(r);
  }
  return String(r);
}

export function pprintFailure(failure: Failure): string {
  const lines: string[] = [];
  lines.push(
    `Parse error at line ${failure.line}, column ${failure.column}:`,
  );
  lines.push(failure.text || "");
  lines.push(marker(failure.text, failure.column!));

  const fullReasons = [
    ...new Set(
      failure.reason
        .filter((r) => r.full)
        .map((r) => printReason(r.expecting)),
    ),
  ];
  const partialReasons = [
    ...new Set(
      failure.reason
        .filter((r) => !r.full)
        .map((r) => printReason(r.expecting)),
    ),
  ];

  const total = fullReasons.length + partialReasons.length;
  if (total === 0) {
    // no reasons
  } else if (total === 1) {
    lines.push("Expected:");
  } else {
    lines.push("Expected one of:");
  }

  for (const r of fullReasons) {
    lines.push(r + " (followed by end-of-string)");
  }
  for (const r of partialReasons) {
    lines.push(r);
  }

  return lines.join("\n");
}

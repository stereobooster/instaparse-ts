// Public API barrel file
export {
  parser,
  parse,
  parses,
  isFailure,
  getFailure,
  formatFailure,
  setDefaultOutputFormat,
  setDefaultInputFormat,
} from "./parser.js";

export { transform } from "./transform.js";
export { addLineAndColumnInfo } from "./line-col.js";
export { usedMemoryOptimization } from "./repeat.js";

// Combinators
export {
  Epsilon,
  opt,
  plus,
  star,
  rep,
  alt,
  ord,
  cat,
  string,
  stringCi,
  unicodeChar,
  regexp,
  nt,
  look,
  neg,
  hide,
  hideTag,
} from "./combinators.js";

// Grammar format helpers
export { ebnf } from "./cfg.js";
export { abnf } from "./abnf.js";

// Span utility
import { getMeta } from "./types.js";

export function span(tree: unknown): [number, number] | null {
  if (tree === null || typeof tree !== "object") return null;
  const meta = getMeta(tree);
  if (!meta) return null;
  const start = meta["instaparse.gll/start-index"] as number | undefined;
  const end = meta["instaparse.gll/end-index"] as number | undefined;
  if (start !== undefined && end !== undefined) return [start, end];
  return null;
}

// Types
export type {
  InstaParser,
  ParseOptions,
  ParserOptions,
  OutputFormat,
  Grammar,
  HiccupNode,
  EnliveNode,
  ParseResult,
} from "./types.js";

export { Failure } from "./types.js";
export type { Parser } from "./types.js";

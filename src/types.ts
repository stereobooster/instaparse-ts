// Shared type definitions for the instaparse TypeScript port

// ============================================================
// Parser Combinator Types (discriminated union on `tag`)
// ============================================================

export interface EpsilonParser {
  tag: "epsilon";
  hide?: boolean;
  red?: Reduction;
}

export interface StringParser {
  tag: "string";
  string: string;
  hide?: boolean;
  red?: Reduction;
}

export interface StringCiParser {
  tag: "string-ci";
  string: string;
  hide?: boolean;
  red?: Reduction;
}

export interface RegexpParser {
  tag: "regexp";
  regexp: RegExp;
  hide?: boolean;
  red?: Reduction;
}

export interface CharParser {
  tag: "char";
  lo: number;
  hi: number;
  hide?: boolean;
  red?: Reduction;
}

export interface NtParser {
  tag: "nt";
  keyword: string;
  hide?: boolean;
  red?: Reduction;
}

export interface AltParser {
  tag: "alt";
  parsers: Parser[];
  hide?: boolean;
  red?: Reduction;
}

export interface CatParser {
  tag: "cat";
  parsers: Parser[];
  hide?: boolean;
  red?: Reduction;
}

export interface OrdParser {
  tag: "ord";
  parser1: Parser;
  parser2: Parser;
  hide?: boolean;
  red?: Reduction;
}

export interface OptParser {
  tag: "opt";
  parser: Parser;
  hide?: boolean;
  red?: Reduction;
}

export interface PlusParser {
  tag: "plus";
  parser: Parser;
  hide?: boolean;
  red?: Reduction;
}

export interface StarParser {
  tag: "star";
  parser: Parser;
  hide?: boolean;
  red?: Reduction;
}

export interface RepParser {
  tag: "rep";
  parser: Parser;
  min: number;
  max: number;
  hide?: boolean;
  red?: Reduction;
}

export interface LookParser {
  tag: "look";
  parser: Parser;
  hide?: boolean;
  red?: Reduction;
}

export interface NegParser {
  tag: "neg";
  parser: Parser;
  hide?: boolean;
  red?: Reduction;
}

export type Parser =
  | EpsilonParser
  | StringParser
  | StringCiParser
  | RegexpParser
  | CharParser
  | NtParser
  | AltParser
  | CatParser
  | OrdParser
  | OptParser
  | PlusParser
  | StarParser
  | RepParser
  | LookParser
  | NegParser;

// ============================================================
// Grammar
// ============================================================

export type Grammar = Map<string, Parser>;

// ============================================================
// Reduction Types
// ============================================================

export interface RawReduction {
  reductionType: "raw";
}

export interface HiccupReduction {
  reductionType: "hiccup";
  key: string;
}

export interface EnliveReduction {
  reductionType: "enlive";
  key: string;
}

export type ReductionSpec = RawReduction | HiccupReduction | EnliveReduction;

export type Reduction = ReductionSpec | ((...args: unknown[]) => unknown);

// ============================================================
// Parse Results
// ============================================================

export type OutputFormat = "hiccup" | "enlive";

// Hiccup: [tag, child1, child2, ...] - tag is always a string
export type HiccupNode = [string, ...(string | HiccupNode)[]];

// Enlive: { tag: string, content: [...] | null }
export interface EnliveNode {
  tag: string;
  content: (string | EnliveNode)[] | null;
}

export type ParseResult = HiccupNode | EnliveNode;

// ============================================================
// Span Metadata (replaces Clojure metadata)
// ============================================================

export interface SpanMeta {
  startIndex: number;
  endIndex: number;
}

export interface SpanMetaWithLineCol extends SpanMeta {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

// Global WeakMap for span metadata (replaces Clojure's with-meta)
export const metaMap = new WeakMap<object, Record<string, unknown>>();

export function getMeta(obj: unknown): Record<string, unknown> | undefined {
  if (obj !== null && typeof obj === "object") {
    return metaMap.get(obj);
  }
  return undefined;
}

export function withMeta<T extends object>(obj: T, meta: Record<string, unknown>): T {
  metaMap.set(obj, meta);
  return obj;
}

export function safeWithMeta(obj: unknown, meta: Record<string, unknown>): unknown {
  if (obj !== null && typeof obj === "object") {
    metaMap.set(obj, meta);
  }
  return obj;
}

export function mergeMeta(obj: unknown, meta: Record<string, unknown>): unknown {
  if (obj !== null && typeof obj === "object") {
    const existing = metaMap.get(obj) || {};
    metaMap.set(obj, { ...meta, ...existing });
  }
  return obj;
}

// ============================================================
// Success / Failure
// ============================================================

export interface Success {
  result: unknown;
  index: number;
}

export class Failure {
  index: number;
  reason: FailureReason[];
  // Augmented fields (added by augmentFailure)
  line?: number;
  column?: number;
  text?: string;

  constructor(index: number, reason: FailureReason[]) {
    this.index = index;
    this.reason = reason;
  }
}

export interface FailureReason {
  tag: string;
  expecting?: unknown;
  full?: boolean;
}

// ============================================================
// Node Builders (for total parse mode)
// ============================================================

export type NodeBuilder = (tag: string, item: unknown) => unknown;

// ============================================================
// Parser Options
// ============================================================

export interface ParseOptions {
  start?: string;
  partial?: boolean;
  total?: boolean;
  unhide?: "tags" | "content" | "all";
  optimize?: "memory";
}

export interface ParserOptions {
  inputFormat?: "ebnf" | "abnf";
  outputFormat?: OutputFormat;
  start?: string;
  stringCi?: boolean;
  allowNamespacedNts?: boolean;
  autoWhitespace?: "standard" | "comma" | InstaParser;
}

// ============================================================
// InstaParser
// ============================================================

export interface InstaParser {
  grammar: Grammar;
  startProduction: string;
  outputFormat: OutputFormat;
}

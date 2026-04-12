/**
 * ABNF grammar parser.
 * Port of abnf.cljc
 */

import { transform } from "./transform.js";
import { ebnf, seqNt, checkGrammar, setCaseInsensitiveLiterals, caseInsensitiveLiterals } from "./cfg.js";
import { parse } from "./gll.js";
import { applyStandardReductions, rawNonTerminalReduction } from "./reduction.js";
import { throwRuntimeException } from "./util.js";
import { Failure } from "./types.js";
import type { Parser, Grammar } from "./types.js";
import { pprintFailure } from "./failure.js";
import {
  Epsilon,
  opt,
  plus,
  star,
  rep,
  alt,
  cat,
  string,
  stringCi,
  regexp,
  nt,
  look,
  neg,
  hide,
  hideTag,
  unicodeChar,
} from "./combinators.js";
import { AutoFlattenSeq } from "./auto-flatten-seq.js";

function normalizeResult(result: unknown): unknown {
  if (result instanceof AutoFlattenSeq) {
    return result.toArray().map(normalizeResult);
  }
  if (Array.isArray(result)) {
    return result.map(normalizeResult);
  }
  return result;
}

// ============================================================
// Case-insensitive non-terminals setting
// ============================================================

let caseInsensitive = false;

// ============================================================
// ABNF Core Rules (RFC 5234)
// ============================================================

const abnfCore = new Map<string, Parser>([
  ["ALPHA", regexp("[a-zA-Z]")],
  ["BIT", regexp("[01]")],
  ["CHAR", regexp("[\\u0001-\\u007F]")],
  ["CR", string("\u000D")],
  ["CRLF", string("\u000D\u000A")],
  ["CTL", regexp("[\\u0000-\\u001F|\\u007F]")],
  ["DIGIT", regexp("[0-9]")],
  ["DQUOTE", string("\u0022")],
  ["HEXDIG", regexp("[0-9a-fA-F]")],
  ["HTAB", string("\u0009")],
  ["LF", string("\u000A")],
  [
    "LWSP",
    alt(
      alt(string("\u0020"), string("\u0009")),
      star(
        cat(
          string("\u000D\u000A"),
          alt(string("\u0020"), string("\u0009")),
        ),
      ),
    ),
  ],
  ["OCTET", regexp("[\\u0000-\\u00FF]")],
  ["SP", string("\u0020")],
  ["VCHAR", regexp("[\\u0021-\\u007E]")],
  ["WSP", alt(string("\u0020"), string("\u0009"))],
]);

// ============================================================
// ABNF Grammar specification
// ============================================================

const abnfGrammarSpec = `
<rulelist> = <opt-whitespace> (rule | hide-tag-rule)+;
rule = rulename-left <defined-as> alternation <opt-whitespace>;
hide-tag-rule = hide-tag <defined-as> alternation <opt-whitespace>;
rulename-left = rulename;
rulename-right = rulename;
<hide-tag> = <'<' opt-whitespace> rulename-left <opt-whitespace '>'>;
defined-as = <opt-whitespace> ('=' | '=/') <opt-whitespace>;
alternation = concatenation (<opt-whitespace '/' opt-whitespace> concatenation)*;
concatenation = repetition (<whitespace> repetition)*;
repetition = [repeat] <opt-whitespace> element;
repeat = NUM | (NUM? '*' NUM?);
<element> = rulename-right | group | hide | option | char-val | num-val
          | look | neg | regexp;
look = <'&' opt-whitespace> element;
neg = <'!' opt-whitespace> element;
<group> = <'(' opt-whitespace> alternation <opt-whitespace ')'>;
option = <'[' opt-whitespace> alternation <opt-whitespace ']'>;
hide = <'<' opt-whitespace> alternation <opt-whitespace '>'>;
char-val = <'\\u0022'> #'[\\u0020-\\u0021\\u0023-\\u007E]'* <'\\u0022'>
         | <'\\u0027'> #'[\\u0020-\\u0026\u0028-\u007E]'* <'\\u0027'>;
<num-val> = <'%'> (bin-val | dec-val | hex-val);
bin-val = <'b'> bin-char
          [ (<'.'> bin-char)+ | ('-' bin-char) ];
bin-char = ('0' | '1')+;
dec-val = <'d'> dec-char
          [ (<'.'> dec-char)+ | ('-' dec-char) ];
dec-char = DIGIT+;
hex-val = <'x'> hex-char
          [ (<'.'> hex-char)+ | ('-' hex-char) ];
hex-char = HEXDIG+;
NUM = DIGIT+;
<DIGIT> = #'[0-9]';
<HEXDIG> = #'[0-9a-fA-F]';
<rulename> = #'[a-zA-Z][-a-zA-Z0-9]*';
opt-whitespace = #'\\s*(?:;.*?(?:\\u000D?\\u000A\\s*|$))*';
whitespace = #'\\s+(?:;.*?\\u000D?\\u000A\\s*)*';
regexp = #"#'[^'\\\\]*(?:\\\\.[^'\\\\]*)*'"
       | #"#\\"[^\\"\\\\]*(?:\\\\.[^\\"\\\\]*)*\\"";
`;

let _abnfParser: Grammar | null = null;

function getAbnfParser(): Grammar {
  if (_abnfParser === null) {
    const combinators = ebnf(abnfGrammarSpec.trim());
    if (combinators instanceof Map) {
      _abnfParser = applyStandardReductions("hiccup", combinators);
    } else {
      throwRuntimeException("ABNF grammar must produce a map of rules");
    }
  }
  return _abnfParser;
}

// ============================================================
// ABNF helpers
// ============================================================

function getCharCombinator(...nums: unknown[]): Parser {
  if (nums[1] === "-") {
    return unicodeChar(nums[0] as number, nums[2] as number);
  }
  return cat(
    ...(nums as number[]).map((n) => unicodeChar(n)),
  );
}

function mergeCore(grammarMap: Map<string, Parser>): Map<string, Parser> {
  const usedNts = new Set(
    [...grammarMap.values()].flatMap(seqNt),
  );
  const result = new Map<string, Parser>();
  for (const [k, v] of abnfCore) {
    if (usedNts.has(k) && !grammarMap.has(k)) {
      result.set(k, v);
    }
  }
  for (const [k, v] of grammarMap) {
    result.set(k, v);
  }
  return result;
}

function isHideTag(p: Parser): boolean {
  return (
    p.red !== undefined &&
    typeof p.red !== "function" &&
    p.red.reductionType === "raw"
  );
}

function altPreservingHideTag(p1: Parser, p2: Parser): Parser {
  const ht1 = isHideTag(p1);
  const ht2 = isHideTag(p2);
  if (ht1 && ht2) {
    return hideTag(alt({ ...p1, red: undefined }, { ...p2, red: undefined }));
  }
  if (ht1) {
    return hideTag(alt({ ...p1, red: undefined }, p2));
  }
  if (ht2) {
    return hideTag(alt(p1, { ...p2, red: undefined }));
  }
  return alt(p1, p2);
}

function processRegexpAbnf(s: string): string {
  // Strip the #' or #" prefix and trailing quote
  const stripped = s.substring(2, s.length - 1);
  return stripped;
}

function stringPlus(s: string, ciByDefault: boolean): Parser {
  // Reuse the logic from cfg
  if (ciByDefault) return stringCi(s);
  return string(s);
}

// ============================================================
// ABNF Transformer
// ============================================================

const abnfTransformer: Record<string, (...args: unknown[]) => unknown> = {
  rule: (...args: unknown[]) => {
    // args: [key, value] where key is from rulename-left, value is from alternation
    const result = new Map<string, Parser>();
    result.set(args[0] as string, args[1] as Parser);
    return result;
  },
  "hide-tag-rule": (...args: unknown[]) => {
    const result = new Map<string, Parser>();
    result.set(args[0] as string, hideTag(args[1] as Parser));
    return result;
  },
  "rulename-left": (...args: unknown[]) => {
    const name = args.join("");
    return caseInsensitive ? name.toUpperCase() : name;
  },
  "rulename-right": (...args: unknown[]) => {
    const name = args.join("");
    return caseInsensitive
      ? nt(name.toUpperCase())
      : nt(name);
  },
  alternation: (...args: unknown[]) => alt(...(args as Parser[])),
  concatenation: (...args: unknown[]) => cat(...(args as Parser[])),
  repeat: (...items: unknown[]) => {
    switch (items.length) {
      case 1:
        if (items[0] === "*") return {};
        return { low: items[0], high: items[0] };
      case 2:
        if (items[0] === "*") return { high: items[1] };
        return { low: items[0] };
      case 3:
        return { low: items[0], high: items[2] };
      default:
        return {};
    }
  },
  repetition: (...args: unknown[]) => {
    if (args.length === 1) return args[0] as Parser;
    const repeatSpec = args[0] as Record<string, number>;
    const element = args[1] as Parser;
    if (Object.keys(repeatSpec).length === 0) return star(element);
    if ("low" in repeatSpec && "high" in repeatSpec)
      return rep(repeatSpec.low, repeatSpec.high, element);
    if ("low" in repeatSpec) {
      if (repeatSpec.low === 1) return plus(element);
      return rep(repeatSpec.low, Infinity, element);
    }
    if ("high" in repeatSpec) {
      if (repeatSpec.high === 1) return opt(element);
      return rep(0, repeatSpec.high, element);
    }
    return star(element);
  },
  option: (...args: unknown[]) => opt(args[0] as Parser),
  hide: (...args: unknown[]) => hide(args[0] as Parser),
  look: (...args: unknown[]) => look(args[0] as Parser),
  neg: (...args: unknown[]) => neg(args[0] as Parser),
  regexp: (...args: unknown[]) => regexp(processRegexpAbnf(args[0] as string)),
  "char-val": (...cs: unknown[]) =>
    stringPlus((cs as string[]).join(""), true),
  "bin-char": (...cs: unknown[]) =>
    parseInt((cs as string[]).join(""), 2),
  "dec-char": (...cs: unknown[]) =>
    parseInt((cs as string[]).join(""), 10),
  "hex-char": (...cs: unknown[]) =>
    parseInt((cs as string[]).join(""), 16),
  "bin-val": (...args: unknown[]) =>
    getCharCombinator(...(args as number[])),
  "dec-val": (...args: unknown[]) =>
    getCharCombinator(...(args as number[])),
  "hex-val": (...args: unknown[]) =>
    getCharCombinator(...(args as number[])),
  NUM: (...args: unknown[]) =>
    parseInt((args as string[]).join(""), 10),
};

// ============================================================
// Build grammar from rules
// ============================================================

function rulesToGrammarMap(
  rules: Map<string, Parser>[],
): Map<string, Parser> {
  let merged = new Map<string, Parser>();
  for (const rule of rules) {
    for (const [k, v] of rule) {
      if (merged.has(k)) {
        merged.set(k, altPreservingHideTag(merged.get(k)!, v));
      } else {
        merged.set(k, v);
      }
    }
  }
  return mergeCore(merged);
}

// ============================================================
// Public API
// ============================================================

export function abnf(
  spec: string,
  opts?: { stringCi?: boolean },
): Map<string, Parser> | Parser {
  const oldCil = caseInsensitiveLiterals;
  try {
    if (opts?.stringCi !== undefined) {
      setCaseInsensitiveLiterals(opts.stringCi);
    }
    const abnfParser = getAbnfParser();
    const tree = parse(abnfParser, "rules-or-parser", spec, false);
    if (tree instanceof Failure) {
      throwRuntimeException(
        "Error parsing grammar specification:\n",
        pprintFailure(tree),
      );
    }

    const normalized = normalizeResult(tree);
    const treeList = Array.isArray(normalized) ? normalized : [normalized];
    if (
      treeList.length > 0 &&
      Array.isArray(treeList[0]) &&
      (treeList[0] as unknown[])[0] === "alternation"
    ) {
      return transform(abnfTransformer, treeList[0]) as Parser;
    }

    const rules = (treeList as unknown[]).map(
      (t) => transform(abnfTransformer, t) as Map<string, Parser>,
    );
    return rulesToGrammarMap(rules);
  } finally {
    setCaseInsensitiveLiterals(oldCil);
  }
}

export function buildParser(
  spec: string,
  outputFormat: string,
): { grammar: Grammar; startProduction: string; outputFormat: string } {
  const abnfParser = getAbnfParser();
  const ruleTree = parse(abnfParser, "rulelist", spec, false);
  if (ruleTree instanceof Failure) {
    throwRuntimeException(
      "Error parsing grammar specification:\n",
      pprintFailure(ruleTree),
    );
  }
  const normalizedTree = normalizeResult(ruleTree);
  const treeList = Array.isArray(normalizedTree) ? normalizedTree : [normalizedTree];
  const rules = treeList.map(
    (t) => transform(abnfTransformer, t) as Map<string, Parser>,
  );
  const grammarMap = rulesToGrammarMap(rules);
  // Get start production from first rule
  const firstRule = rules[0];
  const startProduction = firstRule.keys().next().value as string;
  return {
    grammar: checkGrammar(
      applyStandardReductions(outputFormat, grammarMap),
    ),
    startProduction,
    outputFormat,
  };
}

import type {
  Parser,
  EpsilonParser,
  Reduction,
  Grammar,
  ReductionSpec,
} from "./types.js";
import {
  rawNonTerminalReduction,
  reductionTypes,
  red,
  singleton,
} from "./reduction.js";
import { throwIllegalArgumentException } from "./util.js";

export const Epsilon: EpsilonParser = { tag: "epsilon" };

export function opt(parser: Parser): Parser {
  if (parser === Epsilon) return Epsilon;
  return { tag: "opt", parser };
}

export function plus(parser: Parser): Parser {
  if (parser === Epsilon) return Epsilon;
  return { tag: "plus", parser };
}

export function star(parser: Parser): Parser {
  if (parser === Epsilon) return Epsilon;
  return { tag: "star", parser };
}

export function rep(m: number, n: number, parser: Parser): Parser {
  if (m > n) throw new Error("rep: min must be <= max");
  if (parser === Epsilon) return Epsilon;
  return { tag: "rep", parser, min: m, max: n };
}

export function alt(...parsers: Parser[]): Parser {
  if (parsers.every((p) => p === Epsilon)) return Epsilon;
  if (singleton(parsers)) return parsers[0];
  return { tag: "alt", parsers };
}

function ord2(parser1: Parser, parser2: Parser): Parser {
  return { tag: "ord", parser1, parser2 };
}

export function ord(...args: Parser[]): Parser {
  if (args.length === 0) return Epsilon;
  const [parser1, ...rest] = args;
  const parsers =
    parser1 === Epsilon
      ? rest.filter((p) => p !== Epsilon)
      : rest;
  if (parsers.length === 0) return parser1;
  return ord2(parser1, ord(...parsers));
}

export function cat(...parsers: Parser[]): Parser {
  if (parsers.every((p) => p === Epsilon)) return Epsilon;
  const filtered = parsers.filter((p) => p !== Epsilon);
  if (singleton(filtered)) return filtered[0];
  return { tag: "cat", parsers: filtered };
}

export function string(s: string): Parser {
  if (s === "") return Epsilon;
  return { tag: "string", string: s };
}

export function stringCi(s: string): Parser {
  if (s === "") return Epsilon;
  return { tag: "string-ci", string: s };
}

export function unicodeChar(lo: number, hi?: number): Parser {
  const actualHi = hi ?? lo;
  if (lo > actualHi)
    throw new Error(
      "Character range minimum must be less than or equal the maximum",
    );
  return { tag: "char", lo, hi: actualHi };
}

export function regexp(r: string | RegExp): Parser {
  const source = typeof r === "string" ? r : r.source;
  if (source === "") return Epsilon;
  // Extract inline flags like (?i) at the start and move them to RegExp flags
  let flags = typeof r === "string" ? "" : r.flags.replace(/[gy]/g, "");
  let pattern = source;
  const inlineFlagMatch = pattern.match(/^\(\?([imsu]+)\)/);
  if (inlineFlagMatch) {
    const inlineFlags = inlineFlagMatch[1];
    for (const f of inlineFlags) {
      if (!flags.includes(f)) flags += f;
    }
    pattern = pattern.substring(inlineFlagMatch[0].length);
  }
  // Ensure the regex starts with ^ for matching at front
  const anchored = pattern.startsWith("^")
    ? new RegExp(pattern, flags)
    : new RegExp("^(?:" + pattern + ")", flags);
  return { tag: "regexp", regexp: anchored };
}

export function nt(s: string): Parser {
  return { tag: "nt", keyword: s };
}

export function look(parser: Parser): Parser {
  return { tag: "look", parser };
}

export function neg(parser: Parser): Parser {
  return { tag: "neg", parser };
}

export function hide(parser: Parser): Parser {
  return { ...parser, hide: true };
}

export function hideTag(parser: Parser): Parser {
  return red(parser, rawNonTerminalReduction);
}

// Utility functions for unhiding

export function hiddenTag(parser: Parser): boolean {
  return parser.red === rawNonTerminalReduction;
}

function unhideContent(parser: Parser): Parser {
  let p = parser.hide ? { ...parser, hide: undefined } : parser;
  switch (p.tag) {
    case "opt":
    case "plus":
    case "star":
    case "look":
    case "neg":
    case "rep":
      return { ...p, parser: unhideContent(p.parser) };
    case "alt":
    case "cat":
      return { ...p, parsers: p.parsers.map(unhideContent) };
    case "ord":
      return {
        ...p,
        parser1: unhideContent(p.parser1),
        parser2: unhideContent(p.parser2),
      };
    default:
      return p;
  }
}

export function unhideAllContent(grammar: Grammar): Grammar {
  const result = new Map<string, Parser>();
  for (const [k, v] of grammar) {
    result.set(k, unhideContent(v));
  }
  return result;
}

export function unhideTags(
  reductionType: string,
  grammar: Grammar,
): Grammar {
  const reductionFn = reductionTypes[reductionType];
  if (!reductionFn) {
    throwIllegalArgumentException(
      "Invalid output format ",
      reductionType,
      ". Use :enlive or :hiccup.",
    );
  }
  const result = new Map<string, Parser>();
  for (const [k, v] of grammar) {
    result.set(k, { ...v, red: reductionFn(k) });
  }
  return result;
}

export function unhideAll(
  reductionType: string,
  grammar: Grammar,
): Grammar {
  const reductionFn = reductionTypes[reductionType];
  if (!reductionFn) {
    throwIllegalArgumentException(
      "Invalid output format ",
      reductionType,
      ". Use :enlive or :hiccup.",
    );
  }
  const result = new Map<string, Parser>();
  for (const [k, v] of grammar) {
    result.set(k, { ...unhideContent(v), red: reductionFn(k) });
  }
  return result;
}

// Auto-whitespace support

function autoWhitespaceParser(parser: Parser, wsParser: Parser): Parser {
  switch (parser.tag) {
    case "nt":
    case "epsilon":
      return parser;
    case "opt":
    case "plus":
    case "star":
    case "rep":
    case "look":
    case "neg":
      return {
        ...parser,
        parser: autoWhitespaceParser(parser.parser, wsParser),
      } as Parser;
    case "alt":
    case "cat":
      return {
        ...parser,
        parsers: parser.parsers.map((p) =>
          autoWhitespaceParser(p, wsParser),
        ),
      } as Parser;
    case "ord":
      return {
        ...parser,
        parser1: autoWhitespaceParser(parser.parser1, wsParser),
        parser2: autoWhitespaceParser(parser.parser2, wsParser),
      };
    case "string":
    case "string-ci":
    case "regexp":
      if (parser.red) {
        const { red: r, ...rest } = parser;
        return { ...cat(wsParser, rest as Parser), red: r } as Parser;
      }
      return cat(wsParser, parser);
    case "char":
      if (parser.red) {
        const { red: r, ...rest } = parser;
        return { ...cat(wsParser, rest as Parser), red: r } as Parser;
      }
      return cat(wsParser, parser);
  }
}

export function autoWhitespace(
  grammar: Grammar,
  start: string,
  grammarWs: Grammar,
  startWs: string,
): Grammar {
  const wsParser = hide(opt(nt(startWs)));
  const newGrammarWs = new Map(grammarWs);
  const wsRule = newGrammarWs.get(startWs);
  if (wsRule) {
    newGrammarWs.set(startWs, hideTag(wsRule));
  }

  const modifiedGrammar = new Map<string, Parser>();
  for (const [k, v] of grammar) {
    modifiedGrammar.set(k, autoWhitespaceParser(v, wsParser));
  }

  const startRule = modifiedGrammar.get(start);
  if (startRule) {
    const { red: startRed, ...rest } = startRule;
    const newStart = cat(rest as Parser, wsParser);
    modifiedGrammar.set(
      start,
      startRed ? ({ ...newStart, red: startRed } as Parser) : newStart,
    );
  }

  const finalGrammar = new Map<string, Parser>([
    ...modifiedGrammar,
    ...newGrammarWs,
  ]);
  return finalGrammar;
}

import type { Parser, Grammar } from "./types.js";

function regexpReplace(s: string): string {
  switch (s) {
    case "\n": return "\\n";
    case "\b": return "\\b";
    case "\f": return "\\f";
    case "\r": return "\\r";
    case "\t": return "\\t";
    default: return s;
  }
}

export function regexpToStr(r: RegExp): string {
  return '#"' + r.source.replace(/[\s]/g, regexpReplace) + '"';
}

function numberToHexPadded(n: number): string {
  if (n <= 0xfff) {
    return ("0000" + n.toString(16)).slice(-4);
  }
  return n.toString(16);
}

export function charRangeToStr(lo: number, hi: number): string {
  if (lo === hi) {
    return "%x" + numberToHexPadded(lo);
  }
  return "%x" + numberToHexPadded(lo) + "-" + numberToHexPadded(hi);
}

function parenForTags(
  tagSet: Set<string>,
  hidden: boolean,
  parser: Parser,
): string {
  if (!hidden && tagSet.has(parser.tag)) {
    return "(" + combinatorsToStr(parser, false) + ")";
  }
  return combinatorsToStr(parser, false);
}

const compoundTags = new Set(["alt", "ord", "cat"]);
function parenForCompound(hidden: boolean, parser: Parser): string {
  return parenForTags(compoundTags, hidden, parser);
}

export function combinatorsToStr(p: Parser, hidden = false): string {
  if (!hidden && p.hide) {
    return "<" + combinatorsToStr(p, true) + ">";
  }
  switch (p.tag) {
    case "epsilon":
      return "\u03b5";
    case "opt":
      return parenForCompound(hidden, p.parser) + "?";
    case "plus":
      return parenForCompound(hidden, p.parser) + "+";
    case "star":
      return parenForCompound(hidden, p.parser) + "*";
    case "rep":
      if (p.min !== p.max) {
        return parenForCompound(hidden, p.parser) + "{" + p.min + "," + p.max + "}";
      }
      return parenForCompound(hidden, p.parser) + "{" + p.min + "}";
    case "alt":
      return p.parsers
        .map((sub) => parenForTags(new Set(["ord"]), hidden, sub))
        .join(" | ");
    case "ord":
      return (
        parenForTags(new Set(["alt"]), hidden, p.parser1) +
        " / " +
        parenForTags(new Set(["alt"]), hidden, p.parser2)
      );
    case "cat":
      return p.parsers
        .map((sub) => parenForTags(new Set(["alt", "ord"]), hidden, sub))
        .join(" ");
    case "string":
      return JSON.stringify(p.string);
    case "string-ci":
      return JSON.stringify(p.string);
    case "char":
      return charRangeToStr(p.lo, p.hi);
    case "regexp":
      return regexpToStr(p.regexp);
    case "nt":
      return p.keyword;
    case "look":
      return "&" + parenForCompound(hidden, p.parser);
    case "neg":
      return "!" + parenForCompound(hidden, p.parser);
  }
}

function nonTerminalToStr(nt: string): string {
  return nt;
}

function ruleToStr(nonTerminal: string, parser: Parser): string {
  const red = parser.red;
  if (
    red &&
    typeof red !== "function" &&
    red.reductionType === "raw"
  ) {
    return "<" + nonTerminal + ">" + " = " + combinatorsToStr(parser);
  }
  return nonTerminalToStr(nonTerminal) + " = " + combinatorsToStr(parser);
}

export function parserToStr(grammar: Grammar, start: string): string {
  const lines: string[] = [];
  const startParser = grammar.get(start);
  if (startParser) {
    lines.push(ruleToStr(start, startParser));
  }
  for (const [nt, parser] of grammar) {
    if (nt !== start) {
      lines.push(ruleToStr(nt, parser));
    }
  }
  return lines.join("\n");
}

/**
 * EBNF grammar parser. Bootstraps itself using instaparse combinators.
 * Port of cfg.cljc
 */

import {
  Epsilon,
  opt,
  plus,
  star,
  alt,
  ord,
  cat,
  string,
  stringCi,
  regexp,
  nt,
  look,
  neg,
  hide,
  hideTag,
} from "./combinators.js";
import { applyStandardReductions } from "./reduction.js";
import { parse } from "./gll.js";
import {
  throwRuntimeException,
  throwIllegalArgumentException,
} from "./util.js";
import { Failure } from "./types.js";
import type { Parser, Grammar } from "./types.js";
import { pprintFailure } from "./failure.js";
import { AutoFlattenSeq } from "./auto-flatten-seq.js";

/**
 * Normalize a parse result: convert AutoFlattenSeq to plain arrays recursively.
 * In Clojure, AFS implements Seq so it works transparently. In TypeScript we
 * need to explicitly convert.
 */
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
// Case-insensitive literals setting
// ============================================================

export let caseInsensitiveLiterals: boolean | "default" = "default";

export function setCaseInsensitiveLiterals(
  val: boolean | "default",
): void {
  caseInsensitiveLiterals = val;
}

function stringPlus(s: string, ciByDefault: boolean): Parser {
  switch (caseInsensitiveLiterals) {
    case true:
      return stringCi(s);
    case false:
      return string(s);
    default:
      return ciByDefault ? stringCi(s) : string(s);
  }
}

// ============================================================
// Token regexes
// ============================================================

const singleQuotedString = /^'[^'\\]*(?:\\.[^'\\]*)*'/;
const singleQuotedRegexp = /^#'[^'\\]*(?:\\.[^'\\]*)*'/;
const doubleQuotedString = /^"[^"\\]*(?:\\.[^"\\]*)*"/;
const doubleQuotedRegexp = /^#"[^"\\]*(?:\\.[^"\\]*)*"/;
const insideComment = /^(?:(?!(?:\(\*|\*\)))[\s\S])*/;
const ws = /^[,\s]*/;
const nonTerminalRe = /^[^, \r\t\n<>(){}\[\]+*?:=|'"#&!;./]+/;
const nonTerminalNamespaceAllowedRe =
  /^[^, \r\t\n<>(){}\[\]+*?:=|'"#&!;/.][^, \r\t\n<>(){}\[\]+*?:=|'"#&!;]*/;

const optWhitespace = hide(nt("opt-whitespace"));

// ============================================================
// Build the EBNF meta-grammar from combinators
// ============================================================

function makeCfg(allowNamespacedNts: boolean): Grammar {
  return applyStandardReductions(
    "hiccup",
    new Map<string, Parser>([
      [
        "rules",
        hideTag(cat(optWhitespace, plus(nt("rule")))),
      ],
      [
        "comment",
        cat(string("(*"), nt("inside-comment"), string("*)")),
      ],
      [
        "inside-comment",
        cat(
          regexp(insideComment),
          star(cat(nt("comment"), regexp(insideComment))),
        ),
      ],
      [
        "opt-whitespace",
        cat(regexp(ws), star(cat(nt("comment"), regexp(ws)))),
      ],
      [
        "rule-separator",
        alt(string(":"), string(":="), string("::="), string("=")),
      ],
      [
        "rule",
        cat(
          alt(nt("nt"), nt("hide-nt")),
          optWhitespace,
          hide(nt("rule-separator")),
          optWhitespace,
          nt("alt-or-ord"),
          hide(
            alt(
              nt("opt-whitespace"),
              cat(
                nt("opt-whitespace"),
                alt(string(";"), string(".")),
                nt("opt-whitespace"),
              ),
            ),
          ),
        ),
      ],
      [
        "nt",
        cat(
          neg(nt("epsilon")),
          regexp(
            allowNamespacedNts
              ? nonTerminalNamespaceAllowedRe
              : nonTerminalRe,
          ),
        ),
      ],
      [
        "hide-nt",
        cat(
          hide(string("<")),
          optWhitespace,
          nt("nt"),
          optWhitespace,
          hide(string(">")),
        ),
      ],
      ["alt-or-ord", hideTag(alt(nt("alt"), nt("ord")))],
      [
        "alt",
        cat(
          nt("cat"),
          star(
            cat(
              optWhitespace,
              hide(string("|")),
              optWhitespace,
              nt("cat"),
            ),
          ),
        ),
      ],
      [
        "ord",
        cat(
          nt("cat"),
          plus(
            cat(
              optWhitespace,
              hide(string("/")),
              optWhitespace,
              nt("cat"),
            ),
          ),
        ),
      ],
      [
        "paren",
        cat(
          hide(string("(")),
          optWhitespace,
          nt("alt-or-ord"),
          optWhitespace,
          hide(string(")")),
        ),
      ],
      [
        "hide",
        cat(
          hide(string("<")),
          optWhitespace,
          nt("alt-or-ord"),
          optWhitespace,
          hide(string(">")),
        ),
      ],
      [
        "cat",
        plus(
          cat(
            optWhitespace,
            alt(nt("factor"), nt("look"), nt("neg")),
            optWhitespace,
          ),
        ),
      ],
      [
        "string",
        alt(regexp(singleQuotedString), regexp(doubleQuotedString)),
      ],
      [
        "regexp",
        alt(regexp(singleQuotedRegexp), regexp(doubleQuotedRegexp)),
      ],
      [
        "opt",
        alt(
          cat(
            hide(string("[")),
            optWhitespace,
            nt("alt-or-ord"),
            optWhitespace,
            hide(string("]")),
          ),
          cat(nt("factor"), optWhitespace, hide(string("?"))),
        ),
      ],
      [
        "star",
        alt(
          cat(
            hide(string("{")),
            optWhitespace,
            nt("alt-or-ord"),
            optWhitespace,
            hide(string("}")),
          ),
          cat(nt("factor"), optWhitespace, hide(string("*"))),
        ),
      ],
      [
        "plus",
        cat(nt("factor"), optWhitespace, hide(string("+"))),
      ],
      [
        "look",
        cat(hide(string("&")), optWhitespace, nt("factor")),
      ],
      [
        "neg",
        cat(hide(string("!")), optWhitespace, nt("factor")),
      ],
      [
        "epsilon",
        alt(
          string("Epsilon"),
          string("epsilon"),
          string("EPSILON"),
          string("eps"),
          string("\u03b5"),
        ),
      ],
      [
        "factor",
        hideTag(
          alt(
            nt("nt"),
            nt("string"),
            nt("regexp"),
            nt("opt"),
            nt("star"),
            nt("plus"),
            nt("paren"),
            nt("hide"),
            nt("epsilon"),
          ),
        ),
      ],
      [
        "rules-or-parser",
        hideTag(alt(nt("rules"), nt("alt-or-ord"))),
      ],
    ]),
  );
}

const cfg = makeCfg(false);
const cfgAllowNamespacedNts = makeCfg(true);

// ============================================================
// String/regex processing helpers
// ============================================================

function escapeStr(s: string): string {
  const result: string[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      if (i + 1 < s.length) {
        const c2 = s[i + 1];
        if (c2 === "'") {
          result.push(c2);
          i += 2;
        } else {
          result.push(c, c2);
          i += 2;
        }
      } else {
        throwRuntimeException(
          "Encountered backslash character at end of string: ",
          s,
        );
      }
    } else if (c === '"') {
      result.push("\\", '"');
      i++;
    } else {
      result.push(c);
      i++;
    }
  }
  return result.join("");
}

function processString(s: string): string {
  // Strip outer quotes
  const stripped = s.substring(1, s.length - 1);
  // Convert escaped single quotes, escape double quotes
  const escaped = escapeStr(stripped);
  // Parse the string using JSON (handles \n, \t, etc.)
  try {
    return JSON.parse('"' + escaped + '"');
  } catch {
    // Fallback: return the escaped string as-is
    return escaped;
  }
}

function processRegexp(s: string): string {
  // Strip the #' or #" prefix and trailing quote
  const stripped = s.substring(2, s.length - 1);
  // Convert escaped single quotes
  return escapeStr(stripped);
}

// ============================================================
// Build rules from parse tree
// ============================================================

// Parse tree is in hiccup format: [tag, ...children]
type HiccupTree = [string, ...(string | HiccupTree)[]];

function tag(tree: HiccupTree): string {
  return tree[0];
}

function contents(tree: HiccupTree): (string | HiccupTree)[] {
  return tree.slice(1);
}

function content(tree: HiccupTree): string | HiccupTree {
  return tree[1];
}

function buildRule(tree: HiccupTree): [string, Parser] | Parser {
  switch (tag(tree)) {
    case "rule": {
      const [ntTree, altOrOrd] = contents(tree) as HiccupTree[];
      if (tag(ntTree) === "hide-nt") {
        const innerNt = content(content(ntTree) as HiccupTree) as string;
        return [innerNt, hideTag(buildRule(altOrOrd) as Parser)];
      }
      const ntName = content(ntTree) as string;
      return [ntName, buildRule(altOrOrd) as Parser];
    }
    case "nt":
      return nt(content(tree) as string);
    case "alt":
      return alt(
        ...(contents(tree) as HiccupTree[]).map(
          (c) => buildRule(c) as Parser,
        ),
      );
    case "ord":
      return ord(
        ...(contents(tree) as HiccupTree[]).map(
          (c) => buildRule(c) as Parser,
        ),
      );
    case "paren":
      return buildRule(content(tree) as HiccupTree) as Parser;
    case "hide":
      return hide(buildRule(content(tree) as HiccupTree) as Parser);
    case "cat":
      return cat(
        ...(contents(tree) as HiccupTree[]).map(
          (c) => buildRule(c) as Parser,
        ),
      );
    case "string":
      return stringPlus(processString(content(tree) as string), false);
    case "regexp":
      return regexp(processRegexp(content(tree) as string));
    case "opt":
      return opt(buildRule(content(tree) as HiccupTree) as Parser);
    case "star":
      return star(buildRule(content(tree) as HiccupTree) as Parser);
    case "plus":
      return plus(buildRule(content(tree) as HiccupTree) as Parser);
    case "look":
      return look(buildRule(content(tree) as HiccupTree) as Parser);
    case "neg":
      return neg(buildRule(content(tree) as HiccupTree) as Parser);
    case "epsilon":
      return Epsilon;
    default:
      throwRuntimeException("Unknown tag in parse tree: ", tag(tree));
  }
}

// ============================================================
// Collect non-terminals
// ============================================================

export function seqNt(parser: Parser): string[] {
  switch (parser.tag) {
    case "nt":
      return [parser.keyword];
    case "string":
    case "string-ci":
    case "char":
    case "regexp":
    case "epsilon":
      return [];
    case "opt":
    case "plus":
    case "star":
    case "look":
    case "neg":
    case "rep":
      return seqNt(parser.parser);
    case "alt":
    case "cat":
      return parser.parsers.flatMap(seqNt);
    case "ord":
      return [...seqNt(parser.parser1), ...seqNt(parser.parser2)];
  }
}

export function checkGrammar(grammarMap: Map<string, Parser>): Map<string, Parser> {
  const validNts = new Set(grammarMap.keys());
  const allNts = new Set(
    [...grammarMap.values()].flatMap(seqNt),
  );
  for (const ntName of allNts) {
    if (!validNts.has(ntName)) {
      throwRuntimeException(
        ntName,
        " occurs on the right-hand side of your grammar, but not on the left",
      );
    }
  }
  return grammarMap;
}

// ============================================================
// Public API
// ============================================================

export function buildParser(
  spec: string,
  outputFormat: string,
  allowNamespacedNts = false,
): { grammar: Grammar; startProduction: string; outputFormat: string } {
  const grammar = allowNamespacedNts ? cfgAllowNamespacedNts : cfg;
  const rules = parse(grammar, "rules", spec, false);
  if (rules instanceof Failure) {
    throwRuntimeException(
      "Error parsing grammar specification:\n",
      pprintFailure(rules),
    );
  }
  const normalized = normalizeResult(rules) as HiccupTree[];
  const rulesList = Array.isArray(normalized) ? normalized : [normalized];
  const productions: [string, Parser][] = rulesList.map(
    (r) => buildRule(r as HiccupTree) as [string, Parser],
  );
  const startProduction = productions[0][0];
  return {
    grammar: checkGrammar(
      applyStandardReductions(
        outputFormat,
        new Map(productions),
      ),
    ),
    startProduction,
    outputFormat,
  };
}

export function buildParserFromCombinators(
  grammarMap: Map<string, Parser>,
  outputFormat: string,
  startProduction: string | null,
): { grammar: Grammar; startProduction: string; outputFormat: string } {
  if (startProduction === null) {
    throwIllegalArgumentException(
      "When you build a parser from a map of parser combinators, you must provide a start production using the :start keyword argument.",
    );
  }
  return {
    grammar: checkGrammar(
      applyStandardReductions(outputFormat, grammarMap),
    ),
    startProduction,
    outputFormat,
  };
}

export function ebnf(
  spec: string,
  opts?: { stringCi?: boolean },
): Map<string, Parser> | Parser {
  const oldVal = caseInsensitiveLiterals;
  try {
    if (opts?.stringCi !== undefined) {
      caseInsensitiveLiterals = opts.stringCi;
    }
    const rules = parse(cfg, "rules-or-parser", spec, false);
    if (rules instanceof Failure) {
      throwRuntimeException(
        "Error parsing grammar specification:\n",
        pprintFailure(rules),
      );
    }
    const normalized = normalizeResult(rules) as HiccupTree[];
    const rulesList = Array.isArray(normalized) ? normalized : [normalized];
    if (
      rulesList.length > 0 &&
      Array.isArray(rulesList[0]) &&
      (rulesList[0] as unknown[])[0] === "rule"
    ) {
      return new Map(
        rulesList.map((r) => buildRule(r as HiccupTree) as [string, Parser]),
      );
    }
    return buildRule(rulesList[0] as HiccupTree) as Parser;
  } finally {
    caseInsensitiveLiterals = oldVal;
  }
}

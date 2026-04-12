/**
 * Memory optimization for repetition patterns.
 * Port of repeat.cljc
 */

import { parse as gllParse, Tramp, TopListener, run, startParser, pushListener } from "./gll.js";
import * as c from "./combinators.js";
import {
  AutoFlattenSeq,
  EMPTY as AFS_EMPTY,
  conjFlat,
  autoFlattenSeq,
  convertAfsToVec,
} from "./auto-flatten-seq.js";
import { rawNonTerminalReduction } from "./reduction.js";
import { Failure, getMeta, safeWithMeta } from "./types.js";
import type { Grammar, Parser, InstaParser } from "./types.js";

function emptyResult(result: unknown): boolean {
  if (Array.isArray(result) && result.length === 1) return true;
  if (
    result !== null &&
    typeof result === "object" &&
    "tag" in result &&
    "content" in result
  ) {
    const content = (result as { content: unknown[] | null }).content;
    return !content || content.length === 0;
  }
  if (Array.isArray(result) && result.length === 0) return true;
  return false;
}

const failureSignal = new Failure(0, []);

export function span(parse: unknown): [number, number] | null {
  if (parse === null || typeof parse !== "object") return null;
  const meta = getMeta(parse);
  if (!meta) return null;
  const start = meta["instaparse.gll/start-index"] as number | undefined;
  const end = meta["instaparse.gll/end-index"] as number | undefined;
  if (start !== undefined && end !== undefined) return [start, end];
  return null;
}

function getEnd(parse: unknown, index?: number): number {
  const s = span(parse);
  if (s) return s[1];
  if (typeof parse === "string") {
    return (index ?? 0) + parse.length;
  }
  return 0;
}

function parseFromIndex(
  grammar: Grammar,
  initialParser: Parser,
  text: string,
  index: number,
): unknown[] {
  const tramp = new Tramp(grammar, text);
  pushListener(tramp, [index, initialParser], TopListener(tramp));
  return [...run(tramp)];
}

function selectParse(
  grammar: Grammar,
  initialParser: Parser,
  text: string,
  index: number,
  parses: unknown[],
): [unknown, number, unknown[] | null] | null {
  const length = text.length;
  for (const parse of parses) {
    const s = span(parse);
    const end = s ? s[1] : index + (typeof parse === "string" ? parse.length : 0);
    if (end === length) return [parse, end, null];
    const followUps = parseFromIndex(grammar, initialParser, text, end);
    if (followUps.length > 0) return [parse, end, followUps];
  }
  return null;
}

function repeatParseHiccup(
  grammar: Grammar,
  initialParser: Parser,
  rootTag: string,
  text: string,
  index = 0,
): unknown {
  const length = text.length;
  const firstResult = parseFromIndex(grammar, initialParser, text, index);

  let currentIndex = index;
  let parses = autoFlattenSeq([rootTag]);
  let selection = selectParse(grammar, initialParser, text, currentIndex, firstResult);

  while (true) {
    if (selection === null) return failureSignal;
    const [parse, end, followUps] = selection;
    if (currentIndex === end) return failureSignal;
    if (followUps === null) {
      const result = convertAfsToVec(conjFlat(parses, parse));
      safeWithMeta(result, {
        optimize: "memory",
        "instaparse.gll/start-index": 0,
        "instaparse.gll/end-index": length,
      });
      return result;
    }
    parses = conjFlat(parses, parse);
    currentIndex = end;
    selection = selectParse(grammar, initialParser, text, end, followUps);
  }
}

function repeatParseEnlive(
  grammar: Grammar,
  initialParser: Parser,
  rootTag: string,
  text: string,
  index = 0,
): unknown {
  const length = text.length;
  const firstResult = parseFromIndex(grammar, initialParser, text, index);

  let currentIndex = index;
  let parses: AutoFlattenSeq = AFS_EMPTY;
  let selection = selectParse(grammar, initialParser, text, currentIndex, firstResult);

  while (true) {
    if (selection === null) return failureSignal;
    const [parse, end, followUps] = selection;
    if (currentIndex === end) return failureSignal;
    if (followUps === null) {
      const content = conjFlat(parses, parse);
      const result = { tag: rootTag, content: content.seq() };
      safeWithMeta(result, {
        optimize: "memory",
        "instaparse.gll/start-index": 0,
        "instaparse.gll/end-index": length,
      });
      return result;
    }
    parses = conjFlat(parses, parse);
    currentIndex = end;
    selection = selectParse(grammar, initialParser, text, end, followUps);
  }
}

function repeatParseNoTag(
  grammar: Grammar,
  initialParser: Parser,
  text: string,
  index = 0,
): unknown {
  const length = text.length;
  const firstResult = parseFromIndex(grammar, initialParser, text, index);

  let currentIndex = index;
  let parses: AutoFlattenSeq = AFS_EMPTY;
  let selection = selectParse(grammar, initialParser, text, currentIndex, firstResult);

  while (true) {
    if (selection === null) return failureSignal;
    const [parse, end, followUps] = selection;
    if (currentIndex === end) return failureSignal;
    if (followUps === null) {
      const result = conjFlat(parses, parse);
      safeWithMeta(result, {
        optimize: "memory",
        "instaparse.gll/start-index": 0,
        "instaparse.gll/end-index": length,
      });
      return result;
    }
    parses = conjFlat(parses, parse);
    currentIndex = end;
    selection = selectParse(grammar, initialParser, text, end, followUps);
  }
}

function repeatParse(
  grammar: Grammar,
  initialParser: Parser,
  outputFormat: string,
  text: string,
  rootTag?: string,
): unknown {
  if (!rootTag) {
    return repeatParseNoTag(grammar, initialParser, text);
  }
  if (outputFormat === "hiccup") {
    return repeatParseHiccup(grammar, initialParser, rootTag, text);
  }
  return repeatParseEnlive(grammar, initialParser, rootTag, text);
}

function repeatParseWithHeader(
  grammar: Grammar,
  headerParser: Parser,
  repeatingParser: Parser,
  outputFormat: string | null,
  rootTag: string,
  text: string,
): unknown {
  const length = text.length;
  const headerResults = parseFromIndex(grammar, headerParser, text, 0);
  if (headerResults.length === 0 || headerParser.hide) {
    return failureSignal;
  }
  const headerResult = headerResults.reduce((best, current) =>
    getEnd(current) > getEnd(best) ? current : best,
  );
  const end = getEnd(headerResult);
  const innerParser = (repeatingParser as { parser: Parser }).parser;
  const repeatResult = repeatParseNoTag(grammar, innerParser, text, end);
  const spanMeta = {
    optimize: "memory",
    "instaparse.gll/start-index": 0,
    "instaparse.gll/end-index": length,
  };

  if (
    repeatResult instanceof Failure ||
    (repeatingParser.tag === "star" && emptyResult(repeatResult))
  ) {
    return failureSignal;
  }

  if (outputFormat === "enlive") {
    const content = conjFlat(conjFlat(AFS_EMPTY, headerResult), repeatResult);
    const result = { tag: rootTag, content: content.seq() };
    safeWithMeta(result, spanMeta);
    return result;
  }
  if (outputFormat === "hiccup") {
    const result = convertAfsToVec(
      conjFlat(
        conjFlat(autoFlattenSeq([rootTag]), headerResult),
        repeatResult,
      ),
    );
    safeWithMeta(result, spanMeta);
    return result;
  }
  // No tag
  const result = conjFlat(conjFlat(AFS_EMPTY, headerResult), repeatResult);
  safeWithMeta(result, spanMeta);
  return result;
}

function tryRepeatingParseStrategyWithHeader(
  grammar: Grammar,
  text: string,
  startProduction: string,
  startRule: Parser,
  outputFormat: string,
): unknown {
  if (startRule.tag !== "cat") return failureSignal;
  const parsers = startRule.parsers;
  const repeatingParser = parsers[parsers.length - 1];
  if (
    !(repeatingParser.tag === "star" || repeatingParser.tag === "plus") ||
    repeatingParser.hide ||
    repeatingParser.parser.hide
  ) {
    return failureSignal;
  }
  const headerParser = c.cat(...parsers.slice(0, -1));
  const isRaw =
    startRule.red &&
    typeof startRule.red !== "function" &&
    startRule.red.reductionType === "raw";
  return repeatParseWithHeader(
    grammar,
    headerParser,
    repeatingParser,
    isRaw ? null : outputFormat,
    startProduction,
    text,
  );
}

export function tryRepeatingParseStrategy(
  parser: InstaParser,
  text: string,
  startProduction: string,
): unknown {
  const grammar = parser.grammar;
  const outputFormat = parser.outputFormat;
  const startRule = grammar.get(startProduction);
  if (!startRule) return failureSignal;

  if (startRule.hide) return failureSignal;

  const isRaw =
    startRule.red &&
    typeof startRule.red !== "function" &&
    startRule.red.reductionType === "raw";

  if (isRaw) {
    if (startRule.tag === "star") {
      return repeatParse(
        grammar,
        (startRule as { parser: Parser }).parser,
        outputFormat,
        text,
      );
    }
    if (startRule.tag === "plus") {
      const result = repeatParse(
        grammar,
        (startRule as { parser: Parser }).parser,
        outputFormat,
        text,
      );
      if (emptyResult(result)) return failureSignal;
      return result;
    }
    return tryRepeatingParseStrategyWithHeader(
      grammar,
      text,
      startProduction,
      startRule,
      outputFormat,
    );
  }

  if (startRule.tag === "star") {
    return repeatParse(
      grammar,
      (startRule as { parser: Parser }).parser,
      outputFormat,
      text,
      startProduction,
    );
  }
  if (startRule.tag === "plus") {
    const result = repeatParse(
      grammar,
      (startRule as { parser: Parser }).parser,
      outputFormat,
      text,
      startProduction,
    );
    if (emptyResult(result)) return failureSignal;
    return result;
  }
  return tryRepeatingParseStrategyWithHeader(
    grammar,
    text,
    startProduction,
    startRule,
    outputFormat,
  );
}

export function usedMemoryOptimization(tree: unknown): boolean {
  if (tree === null || typeof tree !== "object") return false;
  const meta = getMeta(tree);
  return meta?.optimize === "memory";
}

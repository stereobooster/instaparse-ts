/**
 * Main parser API.
 * Port of core.cljc
 */

import * as gll from "./gll.js";
import * as cfg from "./cfg.js";
import * as abnfMod from "./abnf.js";
import { nodeBuilders } from "./reduction.js";
import { tryRepeatingParseStrategy } from "./repeat.js";
import {
  unhideAllContent,
  unhideTags,
  unhideAll,
  autoWhitespace,
} from "./combinators.js";
import { parserToStr } from "./print.js";
import {
  Failure,
  type Grammar,
  type Parser as ParserCombinator,
  type InstaParser,
  type ParseOptions,
  type ParserOptions,
  type OutputFormat,
} from "./types.js";
import { pprintFailure } from "./failure.js";
import { throwIllegalArgumentException } from "./util.js";

// ============================================================
// Default formats
// ============================================================

let defaultOutputFormat: OutputFormat = "hiccup";
let defaultInputFormat: "ebnf" | "abnf" = "ebnf";

export function setDefaultOutputFormat(format: OutputFormat): void {
  if (format !== "hiccup" && format !== "enlive") {
    throwIllegalArgumentException(
      "Invalid output format. Use 'hiccup' or 'enlive'.",
    );
  }
  defaultOutputFormat = format;
}

export function setDefaultInputFormat(format: "ebnf" | "abnf"): void {
  if (format !== "ebnf" && format !== "abnf") {
    throwIllegalArgumentException(
      "Invalid input format. Use 'ebnf' or 'abnf'.",
    );
  }
  defaultInputFormat = format;
}

// ============================================================
// Standard whitespace parsers (lazy-initialized)
// ============================================================

let _standardWhitespaceParsers: Record<string, InstaParser> | null = null;

function getStandardWhitespaceParsers(): Record<string, InstaParser> {
  if (!_standardWhitespaceParsers) {
    _standardWhitespaceParsers = {
      standard: parser("whitespace = #'\\s+'"),
      comma: parser("whitespace = #'[,\\s]+'"),
    };
  }
  return _standardWhitespaceParsers;
}

// ============================================================
// Unhide helper
// ============================================================

function unhideParser(
  p: InstaParser,
  unhide?: "tags" | "content" | "all",
): InstaParser {
  if (!unhide) return p;
  switch (unhide) {
    case "content":
      return { ...p, grammar: unhideAllContent(p.grammar) };
    case "tags":
      return { ...p, grammar: unhideTags(p.outputFormat, p.grammar) };
    case "all":
      return { ...p, grammar: unhideAll(p.outputFormat, p.grammar) };
  }
}

// ============================================================
// parse / parses
// ============================================================

export function parse(
  p: InstaParser,
  text: string,
  options?: ParseOptions,
): unknown {
  const startProduction = options?.start ?? p.startProduction;
  const partial = options?.partial ?? false;
  const optimize = options?.optimize;
  const unhide = options?.unhide;

  const actualParser = unhideParser(p, unhide);

  if (options?.total) {
    const nb =
      actualParser.outputFormat === "enlive"
        ? nodeBuilders.enlive
        : nodeBuilders.hiccup;
    return gll.parseTotal(
      actualParser.grammar,
      startProduction,
      text,
      partial,
      nb,
    );
  }

  if (optimize === "memory" && !partial) {
    const result = tryRepeatingParseStrategy(
      actualParser,
      text,
      startProduction,
    );
    if (!isFailure(result)) return result;
    return gll.parse(actualParser.grammar, startProduction, text, partial);
  }

  return gll.parse(actualParser.grammar, startProduction, text, partial);
}

export function* parses(
  p: InstaParser,
  text: string,
  options?: ParseOptions,
): Generator<unknown> {
  const startProduction = options?.start ?? p.startProduction;
  const partial = options?.partial ?? false;
  const unhide = options?.unhide;

  const actualParser = unhideParser(p, unhide);

  if (options?.total) {
    const nb =
      actualParser.outputFormat === "enlive"
        ? nodeBuilders.enlive
        : nodeBuilders.hiccup;
    const results = gll.parsesTotal(
      actualParser.grammar,
      startProduction,
      text,
      partial,
      nb,
    );
    if (Array.isArray(results)) {
      yield* results;
    } else {
      yield* results;
    }
    return;
  }

  yield* gll.parses(actualParser.grammar, startProduction, text, partial);
}

// ============================================================
// parser factory
// ============================================================

export function parser(
  grammarSpecification: string | Map<string, ParserCombinator>,
  options?: ParserOptions,
): InstaParser {
  const inputFormat = options?.inputFormat ?? defaultInputFormat;
  const outputFormat = options?.outputFormat ?? defaultOutputFormat;
  const start = options?.start ?? null;

  let built: {
    grammar: Grammar;
    startProduction: string;
    outputFormat: string;
  };

  if (typeof grammarSpecification === "string") {
    const oldCil = cfg.caseInsensitiveLiterals;
    try {
      if (options?.stringCi !== undefined) {
        cfg.setCaseInsensitiveLiterals(options.stringCi);
      }
      if (inputFormat === "abnf") {
        built = abnfMod.buildParser(grammarSpecification, outputFormat);
      } else {
        built = cfg.buildParser(
          grammarSpecification,
          outputFormat,
          options?.allowNamespacedNts ?? false,
        );
      }
    } finally {
      cfg.setCaseInsensitiveLiterals(oldCil);
    }

    if (start) {
      built.startProduction = start;
    }
  } else if (grammarSpecification instanceof Map) {
    built = cfg.buildParserFromCombinators(
      grammarSpecification,
      outputFormat,
      start ?? null,
    );
  } else {
    throwIllegalArgumentException(
      "Expected string or Map as grammar specification, got ",
      typeof grammarSpecification,
    );
  }

  const result: InstaParser = {
    grammar: built.grammar,
    startProduction: built.startProduction,
    outputFormat: built.outputFormat as OutputFormat,
  };

  // Apply auto-whitespace if specified
  const autoWs = options?.autoWhitespace;
  if (autoWs) {
    let wsParser: InstaParser;
    if (typeof autoWs === "string") {
      const standardParsers = getStandardWhitespaceParsers();
      wsParser = standardParsers[autoWs];
      if (!wsParser) {
        throwIllegalArgumentException(
          "Invalid auto-whitespace option. Use 'standard', 'comma', or a custom parser.",
        );
      }
    } else {
      wsParser = autoWs;
    }
    result.grammar = autoWhitespace(
      result.grammar,
      result.startProduction,
      wsParser.grammar,
      wsParser.startProduction,
    );
  }

  return result;
}

// ============================================================
// Utility functions
// ============================================================

export function isFailure(result: unknown): result is Failure {
  return result instanceof Failure;
}

export function getFailure(result: unknown): Failure | null {
  if (result instanceof Failure) return result;
  return null;
}

export function formatFailure(result: unknown): string {
  if (result instanceof Failure) {
    return pprintFailure(result);
  }
  return "";
}

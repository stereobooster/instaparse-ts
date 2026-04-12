import {
  AutoFlattenSeq,
  EMPTY,
  conjFlat,
  autoFlattenSeq,
  convertAfsToVec,
} from "./auto-flatten-seq.js";
import type { Parser, Reduction, ReductionSpec } from "./types.js";
import { throwIllegalArgumentException } from "./util.js";

export function singleton(s: unknown[]): boolean {
  return s.length === 1;
}

/**
 * Attaches a reduction function to a parser. For expert use only.
 */
export function red(parser: Parser, f: Reduction): Parser {
  return { ...parser, red: f };
}

export const rawNonTerminalReduction: ReductionSpec = {
  reductionType: "raw",
};

export function hiccupNonTerminalReduction(key: string): ReductionSpec {
  return { reductionType: "hiccup", key };
}

export function enliveNonTerminalReduction(key: string): ReductionSpec {
  return { reductionType: "enlive", key };
}

export const reductionTypes: Record<
  string,
  (key: string) => ReductionSpec
> = {
  hiccup: hiccupNonTerminalReduction,
  enlive: enliveNonTerminalReduction,
};

export const nodeBuilders = {
  enlive: (tag: string, item: unknown) => ({
    tag,
    content: [item],
  }),
  hiccup: (tag: string, item: unknown) => [tag, item],
};

export function applyReduction(f: Reduction, result: unknown): unknown {
  if (typeof f === "function") {
    return f(result);
  }
  switch (f.reductionType) {
    case "raw":
      return conjFlat(EMPTY, result);
    case "hiccup": {
      const afs = conjFlat(autoFlattenSeq([f.key]), result);
      return convertAfsToVec(afs);
    }
    case "enlive": {
      const content = conjFlat(EMPTY, result);
      return {
        tag: f.key,
        content: content.length === 0 ? null : content.seq(),
      };
    }
  }
}

export function applyStandardReductions(
  reductionType: string,
  grammar: Map<string, Parser>,
): Map<string, Parser> {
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
    if (v.red) {
      result.set(k, v);
    } else {
      result.set(k, { ...v, red: reductionFn(k) });
    }
  }
  return result;
}

/**
 * GLL (Generalized LL) parsing engine.
 * Port of gll.cljc - the heart of instaparse.
 */

import {
  AutoFlattenSeq,
  EMPTY as AFS_EMPTY,
  conjFlat,
} from "./auto-flatten-seq.js";
import { augmentFailure, pprintFailure } from "./failure.js";
import { applyReduction } from "./reduction.js";
import { combinatorsToStr } from "./print.js";
import {
  Failure,
  type Grammar,
  type Parser,
  type Success,
  type NodeBuilder,
  type FailureReason,
  safeWithMeta,
  mergeMeta,
  metaMap,
} from "./types.js";

// ============================================================
// Parser IDs (for node keys)
// ============================================================

const parserIds = new WeakMap<object, number>();
let nextParserId = 0;

function getParserId(parser: Parser): number {
  let id = parserIds.get(parser);
  if (id === undefined) {
    id = nextParserId++;
    parserIds.set(parser, id);
  }
  return id;
}

type NodeKey = [number, Parser]; // [index, parser]

function nodeKeyStr(nk: NodeKey): string {
  return `${nk[0]}:${getParserId(nk[1])}`;
}

// ============================================================
// Listener IDs (for msg-cache)
// ============================================================

let nextListenerId = 0;

type Listener = ((result: Success) => void) & { _id: number };

function tagListener(fn: (result: Success) => void): Listener {
  const tagged = fn as Listener;
  tagged._id = nextListenerId++;
  return tagged;
}

// ============================================================
// Node
// ============================================================

class Node {
  listeners: Listener[] = [];
  fullListeners: Listener[] = [];
  results: Success[] = [];
  fullResults: Success[] = [];
  private resultKeys = new Set<string>();
  private fullResultKeys = new Set<string>();

  private static resultKey(result: Success): string {
    // For deduplication, we need to identify unique results.
    // The key insight: for the GLL algorithm, what matters is the
    // (result-identity, continue-index) pair. We use JSON serialization
    // for correctness, even though it's not the fastest approach.
    try {
      return JSON.stringify([result.index, result.result]);
    } catch {
      return `${result.index}:${String(result.result)}`;
    }
  }

  addResult(result: Success, full: boolean): boolean {
    const key = Node.resultKey(result);
    const keySet = full ? this.fullResultKeys : this.resultKeys;
    if (keySet.has(key)) return false;
    keySet.add(key);
    if (full) {
      this.fullResults.push(result);
    } else {
      this.results.push(result);
    }
    return true;
  }
}

// ============================================================
// Trampoline
// ============================================================

class Tramp {
  grammar: Grammar;
  text: string;
  failIndex: number;
  nodeBuilder: NodeBuilder | null;

  stack: (() => void)[] = [];
  nextStack: (() => void)[] = [];
  generation = 0;
  negativeListeners = new Map<number, (() => void)[]>();
  msgCache = new Map<string, number>();
  nodes = new Map<string, Node>();
  success: Success | null = null;
  failure: Failure;

  constructor(
    grammar: Grammar,
    text: string,
    failIndex = -1,
    nodeBuilder: NodeBuilder | null = null,
  ) {
    this.grammar = grammar;
    this.text = text;
    this.failIndex = failIndex;
    this.nodeBuilder = nodeBuilder;
    this.failure = new Failure(0, []);
  }
}

// ============================================================
// Trampoline helpers
// ============================================================

function pushStack(tramp: Tramp, item: () => void): void {
  tramp.stack.push(item);
}

function pushMessage(
  tramp: Tramp,
  listener: Listener,
  result: Success,
): void {
  const cacheKey = `${listener._id}:${result.index}`;
  const c = tramp.msgCache.get(cacheKey) ?? 0;
  const f = () => listener(result);

  if (c > tramp.generation) {
    tramp.nextStack.push(f);
  } else {
    tramp.stack.push(f);
  }
  tramp.msgCache.set(cacheKey, c + 1);
}

function listenerExists(tramp: Tramp, nk: NodeKey): boolean {
  const node = tramp.nodes.get(nodeKeyStr(nk));
  return node !== undefined && node.listeners.length > 0;
}

function fullListenerExists(tramp: Tramp, nk: NodeKey): boolean {
  const node = tramp.nodes.get(nodeKeyStr(nk));
  if (!node) return false;
  return node.fullListeners.length > 0 || node.listeners.length > 0;
}

function resultExists(tramp: Tramp, nk: NodeKey): boolean {
  const node = tramp.nodes.get(nodeKeyStr(nk));
  if (!node) return false;
  return node.fullResults.length > 0 || node.results.length > 0;
}

function nodeGet(tramp: Tramp, nk: NodeKey): Node {
  const key = nodeKeyStr(nk);
  let node = tramp.nodes.get(key);
  if (!node) {
    node = new Node();
    tramp.nodes.set(key, node);
  }
  return node;
}

function isTotalSuccess(tramp: Tramp, s: Success): boolean {
  return s.index === tramp.text.length;
}

function makeSuccess(result: unknown, index: number): Success {
  return { result, index };
}

function pushResult(
  tramp: Tramp,
  nodeKey: NodeKey,
  result: Success,
): void {
  const node = nodeGet(tramp, nodeKey);
  const parser = nodeKey[1];

  // Apply hide
  let r = result;
  if (parser.hide) {
    r = { result: null, index: r.index };
  }

  // Apply reduction
  if (parser.red) {
    const reduced = applyReduction(parser.red, r.result);
    r = makeSuccess(
      safeWithMeta(reduced, {
        "instaparse.gll/start-index": nodeKey[0],
        "instaparse.gll/end-index": r.index,
      }),
      r.index,
    );
  }

  const total = isTotalSuccess(tramp, r);

  if (!node.addResult(r, total)) return;

  for (const listener of node.listeners) {
    pushMessage(tramp, listener, r);
  }
  if (total) {
    for (const listener of node.fullListeners) {
      pushMessage(tramp, listener, r);
    }
  }
}

function pushListener(
  tramp: Tramp,
  nodeKey: NodeKey,
  listener: Listener,
): void {
  const alreadyExists = listenerExists(tramp, nodeKey);
  const node = nodeGet(tramp, nodeKey);

  node.listeners.push(listener);

  for (const result of node.results) {
    pushMessage(tramp, listener, result);
  }
  for (const result of node.fullResults) {
    pushMessage(tramp, listener, result);
  }

  if (!alreadyExists) {
    pushStack(tramp, () => parseFn(nodeKey[1], nodeKey[0], tramp));
  }
}

function pushFullListener(
  tramp: Tramp,
  nodeKey: NodeKey,
  listener: Listener,
): void {
  const alreadyExists = fullListenerExists(tramp, nodeKey);
  const node = nodeGet(tramp, nodeKey);

  node.fullListeners.push(listener);

  for (const result of node.fullResults) {
    pushMessage(tramp, listener, result);
  }

  if (!alreadyExists) {
    pushStack(tramp, () => fullParseFn(nodeKey[1], nodeKey[0], tramp));
  }
}

function pushNegativeListener(
  tramp: Tramp,
  creator: NodeKey,
  negativeListener: () => void,
): void {
  const index = creator[0];
  const existing = tramp.negativeListeners.get(index);
  if (existing) {
    existing.push(negativeListener);
  } else {
    tramp.negativeListeners.set(index, [negativeListener]);
  }
}

function success(
  tramp: Tramp,
  nodeKey: NodeKey,
  result: unknown,
  end: number,
): void {
  pushResult(tramp, nodeKey, makeSuccess(result, end));
}

function buildNodeWithMeta(
  nodeBuilder: NodeBuilder | null,
  tag: string,
  content: unknown,
  start: number,
  end: number,
): unknown {
  if (!nodeBuilder) return content;
  const node = nodeBuilder(tag, content);
  safeWithMeta(node, {
    "instaparse.gll/start-index": start,
    "instaparse.gll/end-index": end,
  });
  return node;
}

function fail(
  tramp: Tramp,
  nodeKey: NodeKey,
  index: number,
  reason: FailureReason,
): void {
  const current = tramp.failure;
  if (index > current.index) {
    tramp.failure = new Failure(index, [reason]);
  } else if (index === current.index) {
    current.reason.push(reason);
  }

  if (index === tramp.failIndex) {
    success(
      tramp,
      nodeKey,
      buildNodeWithMeta(
        tramp.nodeBuilder,
        "instaparse/failure",
        tramp.text.substring(index),
        index,
        tramp.text.length,
      ),
      tramp.text.length,
    );
  }
}

// ============================================================
// Listeners
// ============================================================

function NodeListener(nodeKey: NodeKey, tramp: Tramp): Listener {
  return tagListener((result: Success) => {
    pushResult(tramp, nodeKey, result);
  });
}

function LookListener(nodeKey: NodeKey, tramp: Tramp): Listener {
  return tagListener((_result: Success) => {
    success(tramp, nodeKey, null, nodeKey[0]);
  });
}

function CatListener(
  resultsSoFar: AutoFlattenSeq,
  parserSequence: Parser[],
  seqIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    if (seqIndex < parserSequence.length) {
      pushListener(
        tramp,
        [result.index, parserSequence[seqIndex]],
        CatListener(
          newResultsSoFar,
          parserSequence,
          seqIndex + 1,
          nodeKey,
          tramp,
        ),
      );
    } else {
      success(tramp, nodeKey, newResultsSoFar, result.index);
    }
  });
}

function CatFullListener(
  resultsSoFar: AutoFlattenSeq,
  parserSequence: Parser[],
  seqIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    if (seqIndex < parserSequence.length - 1) {
      // More than one parser remaining - use regular listener
      pushListener(
        tramp,
        [result.index, parserSequence[seqIndex]],
        CatFullListener(
          newResultsSoFar,
          parserSequence,
          seqIndex + 1,
          nodeKey,
          tramp,
        ),
      );
    } else if (seqIndex < parserSequence.length) {
      // Exactly one parser remaining - use full listener
      pushFullListener(
        tramp,
        [result.index, parserSequence[seqIndex]],
        CatFullListener(
          newResultsSoFar,
          parserSequence,
          seqIndex + 1,
          nodeKey,
          tramp,
        ),
      );
    } else {
      success(tramp, nodeKey, newResultsSoFar, result.index);
    }
  });
}

function PlusListener(
  resultsSoFar: AutoFlattenSeq,
  parser: Parser,
  prevIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    if (result.index === prevIndex) {
      if (resultsSoFar.length === 0) {
        success(tramp, nodeKey, null, result.index);
      }
      return;
    }
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    pushListener(
      tramp,
      [result.index, parser],
      PlusListener(newResultsSoFar, parser, result.index, nodeKey, tramp),
    );
    success(tramp, nodeKey, newResultsSoFar, result.index);
  });
}

function PlusFullListener(
  resultsSoFar: AutoFlattenSeq,
  parser: Parser,
  prevIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    if (result.index === prevIndex) {
      if (resultsSoFar.length === 0) {
        success(tramp, nodeKey, null, result.index);
      }
      return;
    }
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    if (result.index === tramp.text.length) {
      success(tramp, nodeKey, newResultsSoFar, result.index);
    } else {
      pushListener(
        tramp,
        [result.index, parser],
        PlusFullListener(
          newResultsSoFar,
          parser,
          result.index,
          nodeKey,
          tramp,
        ),
      );
    }
  });
}

function RepListener(
  resultsSoFar: AutoFlattenSeq,
  nResultsSoFar: number,
  parser: Parser,
  m: number,
  n: number,
  _prevIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    const newN = nResultsSoFar + 1;
    if (m <= newN && newN <= n) {
      success(tramp, nodeKey, newResultsSoFar, result.index);
    }
    if (newN < n) {
      pushListener(
        tramp,
        [result.index, parser],
        RepListener(
          newResultsSoFar,
          newN,
          parser,
          m,
          n,
          result.index,
          nodeKey,
          tramp,
        ),
      );
    }
  });
}

function RepFullListener(
  resultsSoFar: AutoFlattenSeq,
  nResultsSoFar: number,
  parser: Parser,
  m: number,
  n: number,
  _prevIndex: number,
  nodeKey: NodeKey,
  tramp: Tramp,
): Listener {
  return tagListener((result: Success) => {
    const newResultsSoFar = conjFlat(resultsSoFar, result.result);
    const newN = nResultsSoFar + 1;
    if (result.index === tramp.text.length) {
      if (m <= newN && newN <= n) {
        success(tramp, nodeKey, newResultsSoFar, result.index);
      }
    } else if (newN < n) {
      pushListener(
        tramp,
        [result.index, parser],
        RepFullListener(
          newResultsSoFar,
          newN,
          parser,
          m,
          n,
          result.index,
          nodeKey,
          tramp,
        ),
      );
    }
  });
}

function TopListener(tramp: Tramp): Listener {
  return tagListener((result: Success) => {
    tramp.success = result;
  });
}

// ============================================================
// Parse functions
// ============================================================

function equalsIgnoreCase(s1: string, s2: string): boolean {
  return s1.toUpperCase() === s2.toUpperCase();
}

function stringParse(
  parser: { tag: "string"; string: string },
  index: number,
  tramp: Tramp,
): void {
  const s = parser.string;
  const text = tramp.text;
  const end = Math.min(text.length, index + s.length);
  const head = text.substring(index, end);
  if (s === head) {
    success(tramp, [index, parser], s, end);
  } else {
    fail(tramp, [index, parser], index, { tag: "string", expecting: s });
  }
}

function stringFullParse(
  parser: { tag: "string"; string: string },
  index: number,
  tramp: Tramp,
): void {
  const s = parser.string;
  const text = tramp.text;
  const end = Math.min(text.length, index + s.length);
  const head = text.substring(index, end);
  if (end === text.length && s === head) {
    success(tramp, [index, parser], s, end);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "string",
      expecting: s,
      full: true,
    });
  }
}

function stringCiParse(
  parser: { tag: "string-ci"; string: string },
  index: number,
  tramp: Tramp,
): void {
  const s = parser.string;
  const text = tramp.text;
  const end = Math.min(text.length, index + s.length);
  const head = text.substring(index, end);
  if (equalsIgnoreCase(s, head)) {
    success(tramp, [index, parser], s, end);
  } else {
    fail(tramp, [index, parser], index, { tag: "string", expecting: s });
  }
}

function stringCiFullParse(
  parser: { tag: "string-ci"; string: string },
  index: number,
  tramp: Tramp,
): void {
  const s = parser.string;
  const text = tramp.text;
  const end = Math.min(text.length, index + s.length);
  const head = text.substring(index, end);
  if (end === text.length && equalsIgnoreCase(s, head)) {
    success(tramp, [index, parser], s, end);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "string",
      expecting: s,
      full: true,
    });
  }
}

function charRangeParse(
  parser: { tag: "char"; lo: number; hi: number },
  index: number,
  tramp: Tramp,
): void {
  const { lo, hi } = parser;
  const text = tramp.text;
  if (index >= text.length) {
    fail(tramp, [index, parser], index, {
      tag: "char",
      expecting: { "char-range": true, lo, hi },
    });
    return;
  }
  if (hi <= 0xffff) {
    const code = text.charCodeAt(index);
    if (lo <= code && code <= hi) {
      success(tramp, [index, parser], String.fromCharCode(code), index + 1);
    } else {
      fail(tramp, [index, parser], index, {
        tag: "char",
        expecting: { "char-range": true, lo, hi },
      });
    }
  } else {
    const codePoint = text.codePointAt(index)!;
    const charStr = String.fromCodePoint(codePoint);
    if (lo <= codePoint && codePoint <= hi) {
      success(
        tramp,
        [index, parser],
        charStr,
        index + charStr.length,
      );
    } else {
      fail(tramp, [index, parser], index, {
        tag: "char",
        expecting: { "char-range": true, lo, hi },
      });
    }
  }
}

function charRangeFullParse(
  parser: { tag: "char"; lo: number; hi: number },
  index: number,
  tramp: Tramp,
): void {
  const { lo, hi } = parser;
  const text = tramp.text;
  const end = text.length;
  if (index >= end) {
    fail(tramp, [index, parser], index, {
      tag: "char",
      expecting: { "char-range": true, lo, hi },
    });
    return;
  }
  if (hi <= 0xffff) {
    const code = text.charCodeAt(index);
    if (index + 1 === end && lo <= code && code <= hi) {
      success(tramp, [index, parser], String.fromCharCode(code), end);
    } else {
      fail(tramp, [index, parser], index, {
        tag: "char",
        expecting: { "char-range": true, lo, hi },
      });
    }
  } else {
    const codePoint = text.codePointAt(index)!;
    const charStr = String.fromCodePoint(codePoint);
    if (
      index + charStr.length === end &&
      lo <= codePoint &&
      codePoint <= hi
    ) {
      success(tramp, [index, parser], charStr, end);
    } else {
      fail(tramp, [index, parser], index, {
        tag: "char",
        expecting: { "char-range": true, lo, hi },
        full: true,
      });
    }
  }
}

// Cached sticky regexps per parser
const stickyRegexpCache = new WeakMap<object, RegExp>();

function getStickyRegexp(parser: { regexp: RegExp }): RegExp {
  let re = stickyRegexpCache.get(parser);
  if (!re) {
    // The regexp already has ^ prepended (done in combinators.ts regexp()),
    // but for sticky matching, we use the 'y' flag with the original source.
    // Remove the ^(?:...) wrapper and use sticky flag instead.
    const source = parser.regexp.source;
    const flags = parser.regexp.flags.replace(/[gy]/g, "");
    // Use sticky flag for efficient matching at specific index
    re = new RegExp(source, flags + "y");
    stickyRegexpCache.set(parser, re);
  }
  return re;
}

function regexpParse(
  parser: { tag: "regexp"; regexp: RegExp },
  index: number,
  tramp: Tramp,
): void {
  // Use the anchored regexp on a substring
  const text = tramp.text;
  const substring = text.substring(index);
  const match = parser.regexp.exec(substring);
  if (match) {
    success(
      tramp,
      [index, parser],
      match[0],
      index + match[0].length,
    );
  } else {
    fail(tramp, [index, parser], index, {
      tag: "regexp",
      expecting: parser.regexp,
    });
  }
}

function regexpFullParse(
  parser: { tag: "regexp"; regexp: RegExp },
  index: number,
  tramp: Tramp,
): void {
  const text = tramp.text;
  const substring = text.substring(index);
  const match = parser.regexp.exec(substring);
  const desiredLength = text.length - index;
  if (match && match[0].length === desiredLength) {
    success(tramp, [index, parser], match[0], text.length);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "regexp",
      expecting: parser.regexp,
      full: true,
    });
  }
}

function catParse(
  parser: { tag: "cat"; parsers: Parser[] },
  index: number,
  tramp: Tramp,
): void {
  const parsers = parser.parsers;
  pushListener(
    tramp,
    [index, parsers[0]],
    CatListener(AFS_EMPTY, parsers, 1, [index, parser], tramp),
  );
}

function catFullParse(
  parser: { tag: "cat"; parsers: Parser[] },
  index: number,
  tramp: Tramp,
): void {
  const parsers = parser.parsers;
  pushListener(
    tramp,
    [index, parsers[0]],
    CatFullListener(AFS_EMPTY, parsers, 1, [index, parser], tramp),
  );
}

function plusParse(
  parser: { tag: "plus"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  const inner = parser.parser;
  pushListener(
    tramp,
    [index, inner],
    PlusListener(AFS_EMPTY, inner, index, [index, parser], tramp),
  );
}

function plusFullParse(
  parser: { tag: "plus"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  const inner = parser.parser;
  pushListener(
    tramp,
    [index, inner],
    PlusFullListener(AFS_EMPTY, inner, index, [index, parser], tramp),
  );
}

function repParse(
  parser: { tag: "rep"; parser: Parser; min: number; max: number },
  index: number,
  tramp: Tramp,
): void {
  const { parser: inner, min: m, max: n } = parser;
  if (m === 0) {
    success(tramp, [index, parser], null, index);
    if (n >= 1) {
      pushListener(
        tramp,
        [index, inner],
        RepListener(AFS_EMPTY, 0, inner, 1, n, index, [index, parser], tramp),
      );
    }
  } else {
    pushListener(
      tramp,
      [index, inner],
      RepListener(AFS_EMPTY, 0, inner, m, n, index, [index, parser], tramp),
    );
  }
}

function repFullParse(
  parser: { tag: "rep"; parser: Parser; min: number; max: number },
  index: number,
  tramp: Tramp,
): void {
  const { parser: inner, min: m, max: n } = parser;
  if (m === 0) {
    success(tramp, [index, parser], null, index);
    if (n >= 1) {
      pushListener(
        tramp,
        [index, inner],
        RepFullListener(
          AFS_EMPTY,
          0,
          inner,
          1,
          n,
          index,
          [index, parser],
          tramp,
        ),
      );
    }
  } else {
    pushListener(
      tramp,
      [index, inner],
      RepFullListener(
        AFS_EMPTY,
        0,
        inner,
        m,
        n,
        index,
        [index, parser],
        tramp,
      ),
    );
  }
}

function starParse(
  parser: { tag: "star"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  const inner = parser.parser;
  pushListener(
    tramp,
    [index, inner],
    PlusListener(AFS_EMPTY, inner, index, [index, parser], tramp),
  );
  success(tramp, [index, parser], null, index);
}

function starFullParse(
  parser: { tag: "star"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  const inner = parser.parser;
  if (index === tramp.text.length) {
    success(tramp, [index, parser], null, index);
  } else {
    pushListener(
      tramp,
      [index, inner],
      PlusFullListener(AFS_EMPTY, inner, index, [index, parser], tramp),
    );
  }
}

function altParse(
  parser: { tag: "alt"; parsers: Parser[] },
  index: number,
  tramp: Tramp,
): void {
  for (const p of parser.parsers) {
    pushListener(tramp, [index, p], NodeListener([index, parser], tramp));
  }
}

function altFullParse(
  parser: { tag: "alt"; parsers: Parser[] },
  index: number,
  tramp: Tramp,
): void {
  for (const p of parser.parsers) {
    pushFullListener(
      tramp,
      [index, p],
      NodeListener([index, parser], tramp),
    );
  }
}

function orderedAltParse(
  parser: { tag: "ord"; parser1: Parser; parser2: Parser },
  index: number,
  tramp: Tramp,
): void {
  const nodeKeyP1: NodeKey = [index, parser.parser1];
  const nodeKeyP2: NodeKey = [index, parser.parser2];
  const listener = NodeListener([index, parser], tramp);
  pushListener(tramp, nodeKeyP1, listener);
  pushNegativeListener(tramp, nodeKeyP1, () =>
    pushListener(tramp, nodeKeyP2, listener),
  );
}

function orderedAltFullParse(
  parser: { tag: "ord"; parser1: Parser; parser2: Parser },
  index: number,
  tramp: Tramp,
): void {
  const nodeKeyP1: NodeKey = [index, parser.parser1];
  const nodeKeyP2: NodeKey = [index, parser.parser2];
  const listener = NodeListener([index, parser], tramp);
  pushFullListener(tramp, nodeKeyP1, listener);
  pushNegativeListener(tramp, nodeKeyP1, () =>
    pushFullListener(tramp, nodeKeyP2, listener),
  );
}

function optParse(
  parser: { tag: "opt"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  pushListener(
    tramp,
    [index, parser.parser],
    NodeListener([index, parser], tramp),
  );
  success(tramp, [index, parser], null, index);
}

function optFullParse(
  parser: { tag: "opt"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  pushFullListener(
    tramp,
    [index, parser.parser],
    NodeListener([index, parser], tramp),
  );
  if (index === tramp.text.length) {
    success(tramp, [index, parser], null, index);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "optional",
      expecting: "end-of-string",
    });
  }
}

function nonTerminalParse(
  parser: { tag: "nt"; keyword: string },
  index: number,
  tramp: Tramp,
): void {
  const inner =
    tramp.grammar.get(parser.keyword) ?? parser;
  pushListener(
    tramp,
    [index, inner],
    NodeListener([index, parser], tramp),
  );
}

function nonTerminalFullParse(
  parser: { tag: "nt"; keyword: string },
  index: number,
  tramp: Tramp,
): void {
  const inner =
    tramp.grammar.get(parser.keyword) ?? parser;
  pushFullListener(
    tramp,
    [index, inner],
    NodeListener([index, parser], tramp),
  );
}

function lookaheadParse(
  parser: { tag: "look"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  pushListener(
    tramp,
    [index, parser.parser],
    LookListener([index, parser], tramp),
  );
}

function lookaheadFullParse(
  parser: { tag: "look"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  if (index === tramp.text.length) {
    lookaheadParse(parser, index, tramp);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "lookahead",
      expecting: "end-of-string",
    });
  }
}

function negativeLookaheadParse(
  parser: { tag: "neg"; parser: Parser },
  index: number,
  tramp: Tramp,
): void {
  const inner = parser.parser;
  const nodeKey: NodeKey = [index, inner];

  if (resultExists(tramp, nodeKey)) {
    fail(tramp, [index, parser], index, { tag: "negative-lookahead" });
    return;
  }

  let failSent = false;
  pushListener(
    tramp,
    nodeKey,
    tagListener((_result: Success) => {
      if (!failSent) {
        failSent = true;
        fail(tramp, [index, parser], index, {
          tag: "negative-lookahead",
          expecting: { NOT: combinatorsToStr(inner) },
        });
      }
    }),
  );

  pushNegativeListener(tramp, nodeKey, () => {
    if (!resultExists(tramp, nodeKey)) {
      success(tramp, [index, parser], null, index);
    }
  });
}

function epsilonParse(
  parser: { tag: "epsilon" },
  index: number,
  tramp: Tramp,
): void {
  success(tramp, [index, parser], null, index);
}

function epsilonFullParse(
  parser: { tag: "epsilon" },
  index: number,
  tramp: Tramp,
): void {
  if (index === tramp.text.length) {
    success(tramp, [index, parser], null, index);
  } else {
    fail(tramp, [index, parser], index, {
      tag: "Epsilon",
      expecting: "end-of-string",
    });
  }
}

// ============================================================
// Parse dispatch
// ============================================================

function parseFn(parser: Parser, index: number, tramp: Tramp): void {
  switch (parser.tag) {
    case "nt": return nonTerminalParse(parser, index, tramp);
    case "alt": return altParse(parser, index, tramp);
    case "cat": return catParse(parser, index, tramp);
    case "string": return stringParse(parser, index, tramp);
    case "string-ci": return stringCiParse(parser, index, tramp);
    case "char": return charRangeParse(parser, index, tramp);
    case "epsilon": return epsilonParse(parser, index, tramp);
    case "opt": return optParse(parser, index, tramp);
    case "plus": return plusParse(parser, index, tramp);
    case "rep": return repParse(parser, index, tramp);
    case "star": return starParse(parser, index, tramp);
    case "regexp": return regexpParse(parser, index, tramp);
    case "look": return lookaheadParse(parser, index, tramp);
    case "neg": return negativeLookaheadParse(parser, index, tramp);
    case "ord": return orderedAltParse(parser, index, tramp);
  }
}

function fullParseFn(parser: Parser, index: number, tramp: Tramp): void {
  switch (parser.tag) {
    case "nt": return nonTerminalFullParse(parser, index, tramp);
    case "alt": return altFullParse(parser, index, tramp);
    case "cat": return catFullParse(parser, index, tramp);
    case "string": return stringFullParse(parser, index, tramp);
    case "string-ci": return stringCiFullParse(parser, index, tramp);
    case "char": return charRangeFullParse(parser, index, tramp);
    case "epsilon": return epsilonFullParse(parser, index, tramp);
    case "opt": return optFullParse(parser, index, tramp);
    case "plus": return plusFullParse(parser, index, tramp);
    case "rep": return repFullParse(parser, index, tramp);
    case "star": return starFullParse(parser, index, tramp);
    case "regexp": return regexpFullParse(parser, index, tramp);
    case "look": return lookaheadFullParse(parser, index, tramp);
    case "neg": return negativeLookaheadParse(parser, index, tramp);
    case "ord": return orderedAltFullParse(parser, index, tramp);
  }
}

// ============================================================
// Run loop
// ============================================================

function* run(tramp: Tramp): Generator<unknown> {
  let foundResult = false;
  while (true) {
    if (tramp.success !== null) {
      const result = tramp.success.result;
      tramp.success = null;
      foundResult = true;
      yield result;
      continue;
    }

    if (tramp.stack.length > 0) {
      const top = tramp.stack.pop()!;
      top();
      continue;
    }

    if (tramp.negativeListeners.size > 0) {
      // Process highest-index negative listener first
      let maxIndex = -1;
      for (const idx of tramp.negativeListeners.keys()) {
        if (idx > maxIndex) maxIndex = idx;
      }
      const listeners = tramp.negativeListeners.get(maxIndex)!;
      const listener = listeners.pop()!;
      if (listeners.length === 0) {
        tramp.negativeListeners.delete(maxIndex);
      }
      listener();
      continue;
    }

    if (foundResult) {
      // Swap stacks
      tramp.stack = tramp.nextStack;
      tramp.nextStack = [];
      tramp.generation++;
      foundResult = false;
      continue;
    }

    return;
  }
}

// ============================================================
// Start parser
// ============================================================

function startParser(
  tramp: Tramp,
  parser: Parser,
  partial: boolean,
): void {
  if (partial) {
    pushListener(tramp, [0, parser], TopListener(tramp));
  } else {
    pushFullListener(tramp, [0, parser], TopListener(tramp));
  }
}

// ============================================================
// Public API
// ============================================================

import { nt } from "./combinators.js";
import { nodeBuilders } from "./reduction.js";

export function parse(
  grammar: Grammar,
  start: string,
  text: string,
  partial: boolean,
): unknown {
  const tramp = new Tramp(grammar, text);
  const parser = nt(start);
  startParser(tramp, parser, partial);
  const gen = run(tramp);
  const first = gen.next();
  if (first.done) {
    return augmentFailure(tramp.failure, text);
  }
  return first.value;
}

export function* parses(
  grammar: Grammar,
  start: string,
  text: string,
  partial: boolean,
): Generator<unknown> {
  const tramp = new Tramp(grammar, text);
  const parser = nt(start);
  startParser(tramp, parser, partial);
  let hasResult = false;
  for (const result of run(tramp)) {
    hasResult = true;
    yield result;
  }
  if (!hasResult) {
    // Attach failure info to the empty result
    augmentFailure(tramp.failure, text);
  }
}

export function parseTotal(
  grammar: Grammar,
  start: string,
  text: string,
  partial: boolean,
  nodeBuilder: NodeBuilder,
): unknown {
  const result = parse(grammar, start, text, partial);
  if (result instanceof Failure) {
    return parseTotalAfterFail(
      grammar,
      start,
      text,
      result.index,
      partial,
      nodeBuilder,
    );
  }
  return result;
}

function buildTotalFailureNode(
  nodeBuilder: NodeBuilder,
  start: string,
  text: string,
): unknown {
  const failNode = buildNodeWithMeta(
    nodeBuilder,
    "instaparse/failure",
    text,
    0,
    text.length,
  );
  return buildNodeWithMeta(nodeBuilder, start, failNode, 0, text.length);
}

function parseTotalAfterFail(
  grammar: Grammar,
  start: string,
  text: string,
  failIndex: number,
  partial: boolean,
  nodeBuilder: NodeBuilder,
): unknown {
  const tramp = new Tramp(grammar, text, failIndex, nodeBuilder);
  const parser = nt(start);
  startParser(tramp, parser, partial);
  const gen = run(tramp);
  const first = gen.next();
  if (first.done) {
    return buildTotalFailureNode(nodeBuilder, start, text);
  }
  return first.value;
}

export function parsesTotal(
  grammar: Grammar,
  start: string,
  text: string,
  partial: boolean,
  nodeBuilder: NodeBuilder,
): Generator<unknown> | unknown[] {
  const allParses = [...parses(grammar, start, text, partial)];
  if (allParses.length > 0) {
    return allParses;
  }
  // Replay with total parse
  return parsesTotalAfterFail(grammar, start, text, partial, nodeBuilder);
}

function* parsesTotalAfterFail(
  grammar: Grammar,
  start: string,
  text: string,
  partial: boolean,
  nodeBuilder: NodeBuilder,
): Generator<unknown> {
  // Get the failure index from a regular parse attempt
  const trampProbe = new Tramp(grammar, text);
  startParser(trampProbe, nt(start), partial);
  // Exhaust the generator to determine failure index
  for (const _ of run(trampProbe)) {
    /* consume */
  }
  const failIndex = trampProbe.failure.index;

  const tramp = new Tramp(grammar, text, failIndex, nodeBuilder);
  const parser = nt(start);
  startParser(tramp, parser, partial);
  let hasResult = false;
  for (const result of run(tramp)) {
    hasResult = true;
    yield result;
  }
  if (!hasResult) {
    yield buildTotalFailureNode(nodeBuilder, start, text);
  }
}

// Re-export for use by other modules
export { Tramp, TopListener, run, startParser, pushListener, pushFullListener };
export { makeSuccess, safeWithMeta as gllSafeWithMeta, mergeMeta as gllMergeMeta };
export type { NodeKey };

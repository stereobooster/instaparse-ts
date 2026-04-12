import { Failure, getMeta, safeWithMeta } from "./types.js";
import { throwIllegalArgumentException } from "./util.js";

interface Cursor {
  index: number;
  line: number;
  column: number;
}

function advanceCursor(
  cursor: Cursor,
  text: string,
  newIndex: number,
): Cursor {
  if (cursor.index === newIndex) return cursor;
  let { index, line, column } = cursor;
  while (index < newIndex) {
    if (text[index] === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
    index++;
  }
  return { index, line, column };
}

function makeLineColFn(
  text: string,
  startLine: number,
  startColumn: number,
): (i: number) => Cursor {
  let cursor: Cursor = { index: 0, line: startLine, column: startColumn };
  return (i: number): Cursor => {
    cursor = advanceCursor(cursor, text, i);
    return cursor;
  };
}

function hiccupAddLineColSpans(
  lineColFn: (i: number) => Cursor,
  parseTree: unknown,
): unknown {
  if (!Array.isArray(parseTree) || parseTree.length === 0) {
    return parseTree;
  }

  const meta = getMeta(parseTree) || {};
  const startIndex = meta["instaparse.gll/start-index"] as
    | number
    | undefined;
  const endIndex = meta["instaparse.gll/end-index"] as
    | number
    | undefined;

  if (startIndex !== undefined && endIndex !== undefined) {
    const startCursor = lineColFn(startIndex);
    const children = parseTree
      .slice(1)
      .map((child) => hiccupAddLineColSpans(lineColFn, child));
    const endCursor = lineColFn(endIndex);

    const result = [parseTree[0], ...children];
    safeWithMeta(result, {
      ...meta,
      "instaparse.gll/start-line": startCursor.line,
      "instaparse.gll/start-column": startCursor.column,
      "instaparse.gll/end-line": endCursor.line,
      "instaparse.gll/end-column": endCursor.column,
    });
    return result;
  }

  return parseTree;
}

function enliveAddLineColSpans(
  lineColFn: (i: number) => Cursor,
  parseTree: unknown,
): unknown {
  if (
    parseTree === null ||
    typeof parseTree !== "object" ||
    !("tag" in parseTree)
  ) {
    return parseTree;
  }

  const node = parseTree as { tag: string; content: unknown[] | null };
  const meta = getMeta(parseTree) || {};
  const startIndex = meta["instaparse.gll/start-index"] as
    | number
    | undefined;
  const endIndex = meta["instaparse.gll/end-index"] as
    | number
    | undefined;

  if (startIndex !== undefined && endIndex !== undefined) {
    const startCursor = lineColFn(startIndex);
    const children = (node.content || []).map((child) =>
      enliveAddLineColSpans(lineColFn, child),
    );
    const endCursor = lineColFn(endIndex);

    const result = { ...node, content: children };
    safeWithMeta(result, {
      ...meta,
      "instaparse.gll/start-line": startCursor.line,
      "instaparse.gll/start-column": startCursor.column,
      "instaparse.gll/end-line": endCursor.line,
      "instaparse.gll/end-column": endCursor.column,
    });
    return result;
  }

  return parseTree;
}

export function addLineAndColumnInfo(
  text: string,
  parseTree: unknown,
  startLine = 1,
  startColumn = 1,
): unknown {
  const lineColFn = makeLineColFn(text, startLine, startColumn);

  if (parseTree === null || parseTree === undefined) return parseTree;

  if (parseTree instanceof Failure) return parseTree;

  // Enlive tree
  if (
    typeof parseTree === "object" &&
    "tag" in parseTree
  ) {
    return enliveAddLineColSpans(lineColFn, parseTree);
  }

  // Hiccup tree
  if (
    Array.isArray(parseTree) &&
    parseTree.length > 0 &&
    typeof parseTree[0] === "string"
  ) {
    return hiccupAddLineColSpans(lineColFn, parseTree);
  }

  // Sequence of trees (hidden root tag)
  if (Array.isArray(parseTree)) {
    if (
      parseTree.length > 0 &&
      typeof parseTree[0] === "object" &&
      parseTree[0] !== null &&
      "tag" in parseTree[0]
    ) {
      return parseTree.map((t) => enliveAddLineColSpans(lineColFn, t));
    }
    if (
      parseTree.length > 0 &&
      Array.isArray(parseTree[0]) &&
      typeof parseTree[0][0] === "string"
    ) {
      return parseTree.map((t) => hiccupAddLineColSpans(lineColFn, t));
    }
  }

  throwIllegalArgumentException(
    "Invalid parse-tree, not recognized as either enlive or hiccup format.",
  );
}

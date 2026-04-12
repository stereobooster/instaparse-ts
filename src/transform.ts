import { Failure, getMeta, safeWithMeta, mergeMeta } from "./types.js";
import { throwIllegalArgumentException } from "./util.js";

type TransformMap = Record<string, (...args: unknown[]) => unknown>;

function mergeMetaSafe(
  obj: unknown,
  metamap: Record<string, unknown>,
): unknown {
  if (obj !== null && typeof obj === "object") {
    return mergeMeta(obj, metamap);
  }
  return obj;
}

function enliveTransform(
  transformMap: TransformMap,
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
  const transformFn = transformMap[node.tag];
  const meta = getMeta(parseTree) || {};

  if (transformFn) {
    const transformedChildren = (node.content || []).map((child) =>
      enliveTransform(transformMap, child),
    );
    const result = transformFn(...transformedChildren);
    return mergeMetaSafe(result, meta);
  }

  if (node.tag) {
    const newContent = (node.content || []).map((child) =>
      enliveTransform(transformMap, child),
    );
    return { ...node, content: newContent };
  }

  return parseTree;
}

function hiccupTransform(
  transformMap: TransformMap,
  parseTree: unknown,
): unknown {
  if (!Array.isArray(parseTree) || parseTree.length === 0) {
    return parseTree;
  }

  const tag = parseTree[0];
  if (typeof tag !== "string") return parseTree;

  const meta = getMeta(parseTree) || {};
  const transformFn = transformMap[tag];

  if (transformFn) {
    const transformedChildren = parseTree
      .slice(1)
      .map((child) => hiccupTransform(transformMap, child));
    const result = transformFn(...transformedChildren);
    return mergeMetaSafe(result, meta);
  }

  const newChildren = parseTree
    .slice(1)
    .map((child) => hiccupTransform(transformMap, child));
  const result = [tag, ...newChildren];
  safeWithMeta(result, meta);
  return result;
}

export function transform(
  transformMap: TransformMap,
  parseTree: unknown,
): unknown {
  if (typeof parseTree === "string") {
    return parseTree;
  }

  if (
    parseTree !== null &&
    typeof parseTree === "object" &&
    "tag" in parseTree
  ) {
    return enliveTransform(transformMap, parseTree);
  }

  if (
    Array.isArray(parseTree) &&
    parseTree.length > 0 &&
    typeof parseTree[0] === "string"
  ) {
    return hiccupTransform(transformMap, parseTree);
  }

  if (Array.isArray(parseTree)) {
    return parseTree.map((item) => transform(transformMap, item));
  }

  if (parseTree instanceof Failure) {
    return parseTree;
  }

  throwIllegalArgumentException(
    "Invalid parse-tree, not recognized as either enlive or hiccup format.",
  );
}

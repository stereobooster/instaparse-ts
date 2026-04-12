/**
 * AutoFlattenSeq: An efficient data structure for building parse tree children
 * incrementally during GLL parsing. Supports O(1) nesting of large sequences
 * and lazy flattening on demand.
 *
 * Port of auto_flatten_seq.cljc
 */

const THRESHOLD = 32;

export class AutoFlattenSeq {
  readonly v: unknown[];
  readonly cnt: number;
  readonly dirty: boolean;
  private cachedFlat: unknown[] | null;

  constructor(v: unknown[], cnt: number, dirty: boolean) {
    this.v = v;
    this.cnt = cnt;
    this.dirty = dirty;
    this.cachedFlat = null;
  }

  get length(): number {
    return this.cnt;
  }

  conjFlat(obj: unknown): AutoFlattenSeq {
    if (obj === null || obj === undefined) return this;
    if (obj instanceof AutoFlattenSeq) {
      if (this.cnt === 0) return obj;
      if (obj.cnt <= THRESHOLD) {
        return new AutoFlattenSeq(
          [...this.v, ...obj.v],
          this.cnt + obj.cnt,
          this.dirty || obj.dirty,
        );
      }
      return new AutoFlattenSeq(
        [...this.v, obj],
        this.cnt + obj.cnt,
        true,
      );
    }
    return new AutoFlattenSeq(
      [...this.v, obj],
      this.cnt + 1,
      this.dirty,
    );
  }

  toArray(): unknown[] {
    if (this.cachedFlat !== null) return this.cachedFlat;
    if (!this.dirty) {
      this.cachedFlat = this.v;
    } else {
      this.cachedFlat = flattenDeep(this.v);
    }
    return this.cachedFlat;
  }

  seq(): unknown[] {
    return this.toArray();
  }
}

function flattenDeep(arr: unknown[]): unknown[] {
  const result: unknown[] = [];
  const stack: unknown[] = [...arr];
  // Process in order (not reversed) to maintain sequence
  let i = 0;
  while (i < stack.length) {
    const item = stack[i];
    i++;
    if (item instanceof AutoFlattenSeq) {
      // Insert the AFS's inner items at position i
      stack.splice(i, 0, ...item.v);
    } else {
      result.push(item);
    }
  }
  return result;
}

export const EMPTY = new AutoFlattenSeq([], 0, false);

export function autoFlattenSeq(v: unknown[]): AutoFlattenSeq {
  return new AutoFlattenSeq(v, v.length, false);
}

export function isAfs(s: unknown): s is AutoFlattenSeq {
  return s instanceof AutoFlattenSeq;
}

export function conjFlat(afs: AutoFlattenSeq, obj: unknown): AutoFlattenSeq {
  return afs.conjFlat(obj);
}

/**
 * Converts an AutoFlattenSeq into a flat array.
 * This is the TypeScript equivalent of Clojure's FlattenOnDemandVector.
 * In the Clojure version, this returns a lazy vector; here we just flatten.
 */
export function convertAfsToVec(afs: AutoFlattenSeq): unknown[] {
  if (afs.dirty) {
    return afs.toArray();
  }
  return afs.v;
}

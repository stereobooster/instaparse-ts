# Porting Instaparse from Clojure to TypeScript

This document describes how the Clojure instaparse library (v1.5.0) was ported to TypeScript. It covers the architectural decisions, the Clojure-to-TypeScript pattern mapping, what was changed, and what was intentionally omitted.

## Source overview

The original Clojure library has 17 source files totaling ~3,600 lines of `.cljc` (Clojure/ClojureScript portable) code. The TypeScript port has 15 source files totaling ~4,300 lines.

### Module mapping

| Clojure module                        | TypeScript module                   | Notes                                                                                                  |
| ------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `core.cljc` (381 lines)               | `parser.ts` (270) + `index.ts` (68) | `defparser` macro dropped; `IFn` → `.parse()` method                                                   |
| `gll.cljc` (1,062 lines)              | `gll.ts` (1,391)                    | Largest module. Atoms → mutable fields. `lazy-seq` → generators. `Segment` type dropped.               |
| `cfg.cljc` (346 lines)                | `cfg.ts` (564)                      | `safe-read-string` → JSON.parse. Added `normalizeResult` for AFS→array conversion.                     |
| `abnf.cljc` (270 lines)               | `abnf.ts` (378)                     | `precompile-cljs-grammar` macro → lazy init at runtime.                                                |
| `combinators_source.cljc` (189 lines) | `combinators.ts` (284)              | Merged with `combinators.cljc`. Added unhide/auto-whitespace logic.                                    |
| `combinators.cljc` (34 lines)         | (merged into `combinators.ts`)      | `defclone` macro → direct re-exports                                                                   |
| `reduction.cljc` (56 lines)           | `reduction.ts` (92)                 | Direct port.                                                                                           |
| `transform.cljc` (81 lines)           | `transform.ts` (115)                | Direct port.                                                                                           |
| `auto_flatten_seq.cljc` (528 lines)   | `auto-flatten-seq.ts` (109)         | **Heavily simplified.** Dropped hash computation, `FlattenOnDemandVector`, Clojure protocol machinery. |
| `failure.cljc` (86 lines)             | `failure.ts` (105)                  | Direct port.                                                                                           |
| `print.cljc` (110 lines)              | `print.ts` (125)                    | Direct port.                                                                                           |
| `repeat.cljc` (218 lines)             | `repeat.ts` (363)                   | Direct port.                                                                                           |
| `line_col.cljc` (104 lines)           | `line-col.ts` (171)                 | Direct port.                                                                                           |
| `viz.clj` (108 lines)                 | —                                   | Not ported. Only `span()` utility is kept (in `index.ts`).                                             |
| `viz.cljs` (15 lines)                 | —                                   | Not ported.                                                                                            |
| `util.cljc` (24 lines)                | `util.ts` (14)                      | Simplified to one error class.                                                                         |
| `macros.clj` (24 lines)               | —                                   | `defclone` / `set-global-var!` not needed.                                                             |
| —                                     | `types.ts` (287)                    | **New.** All type definitions, metadata WeakMap.                                                       |

## Clojure-to-TypeScript pattern mapping

### Records → Classes / Interfaces

Clojure `defrecord` creates an immutable record type with field access and structural equality. In TypeScript:

- **`Tramp` record** → `Tramp` class with mutable fields. In Clojure, each field was an `atom` (mutable reference); in TypeScript they are plain mutable properties.
- **`Node` record** → `Node` class. Clojure's `(atom #{})` for result sets became `Set<string>` for deduplication with `JSON.stringify` keys.
- **`Failure` record** → `Failure` class.
- **`Parser` record** → `InstaParser` interface.

### Atoms → Mutable fields

Every `(atom ...)` in the Clojure `Tramp` record became a mutable class field:

```clojure
;; Clojure
(defrecord Tramp [... stack next-stack generation ...])
;; where stack is (atom []), generation is (atom 0)
(swap! (:stack tramp) conj item)
```

```typescript
// TypeScript
class Tramp {
  stack: (() => void)[] = [];
  generation = 0;
}
tramp.stack.push(item);
```

### Metadata → WeakMap

Clojure attaches metadata to any object via `with-meta`. Parse tree nodes carry `::start-index` and `::end-index` metadata. TypeScript has no native metadata mechanism.

**Solution:** A global `WeakMap<object, Record<string, unknown>>` stores metadata. Helper functions `safeWithMeta`, `getMeta`, `mergeMeta` in `types.ts` mirror the Clojure API. The `span()` function reads from this WeakMap.

```typescript
const metaMap = new WeakMap<object, Record<string, unknown>>();

function safeWithMeta(obj: unknown, meta: Record<string, unknown>): unknown {
  if (obj !== null && typeof obj === "object") {
    metaMap.set(obj, meta);
  }
  return obj;
}
```

### Lazy sequences → Generators

Clojure's `lazy-seq` / `cons` produces parse results lazily. The `run` function is the core execution loop:

```clojure
;; Clojure
(defn run [tramp found-result?]
  (cond
    @(:success tramp)
    (cons (:result @(:success tramp))
          (lazy-seq (do (reset! (:success tramp) nil) (run tramp true))))
    ...))
```

```typescript
// TypeScript
function* run(tramp: Tramp): Generator<unknown> {
  while (true) {
    if (tramp.success !== null) {
      yield tramp.success.result;
      tramp.success = null;
      foundResult = true;
      continue;
    }
    // ... stack processing ...
  }
}
```

Generators are the natural TypeScript equivalent -- they suspend at `yield`, preserving the trampoline state for continued execution.

### Tag dispatch → switch statements

Clojure dispatches on parser tags with `case`:

```clojure
(case (:tag parser)
  :nt (non-terminal-parse parser index tramp)
  :alt (alt-parse parser index tramp)
  ...)
```

TypeScript uses a `switch` on the discriminated union's `tag` field:

```typescript
switch (parser.tag) {
  case "nt":
    return nonTerminalParse(parser, index, tramp);
  case "alt":
    return altParse(parser, index, tramp);
  // ...
}
```

TypeScript narrows the type in each `case` branch, giving full type safety.

### Parser combinators → Discriminated unions

Clojure parsers are plain maps like `{:tag :string :string "hello"}`. In TypeScript these become a discriminated union on `tag`:

```typescript
type Parser =
  | { tag: "string"; string: string; hide?: boolean; red?: Reduction }
  | { tag: "regexp"; regexp: RegExp; hide?: boolean; red?: Reduction }
  | { tag: "alt"; parsers: Parser[]; hide?: boolean; red?: Reduction };
// ... 12 more variants
```

### Node keys → String keys

In Clojure, the GLL node map is keyed by `[index parser]` pairs, relying on structural equality. JavaScript `Map` uses reference equality for objects, so `[0, parserObj]` wouldn't work as a key.

**Solution:** Each parser object gets a unique numeric ID via a `WeakMap<object, number>`. Node keys are strings like `"42:7"` (index 42, parser ID 7).

### Listener identity → Numeric IDs

The Clojure `msg-cache` uses `[listener index]` as a key, relying on listener identity. Since JavaScript closures have no stable identity for use as map keys, each listener closure is tagged with a numeric `_id` property.

### Persistent data structures → Mutable arrays / Sets

Clojure's persistent vectors and sets are replaced with plain JavaScript arrays and Sets. The result deduplication in `Node` uses `Set<string>` with `JSON.stringify` keys.

### Segment type → Not needed

The Clojure `Segment` class exists because Java 7+ copies the underlying char array on `String.substring()`. JavaScript engines (V8, SpiderMonkey) already return efficient string views from `substring()`, so no special type is needed.

For regex matching, the Clojure JVM code uses `Matcher.lookingAt()` on a `Segment` subsequence. The TypeScript version uses the anchored regex (`^` prefix) on a substring, or could use the sticky flag (`y`) for index-based matching.

### AutoFlattenSeq simplification

The Clojure `AutoFlattenSeq` (528 lines) is a complex custom data type with:

- Incremental hash computation (`hash-conj`, `hash-cat`, `expt`)
- Custom equality based on hash + structural comparison
- Lazy flattening via `flat-seq`
- `FlattenOnDemandVector` for deferred flattening with thread-safe refs

The TypeScript version (109 lines) is dramatically simpler because:

1. **No hash computation needed** -- GLL node keys use string-based parser IDs, not structural equality on results
2. **No `FlattenOnDemandVector`** -- `convertAfsToVec()` eagerly flattens (JavaScript has no ref/dosync)
3. **No protocol machinery** -- just a class with `conjFlat()` and `toArray()`

The core logic is preserved: items below the threshold (32) are inlined; larger sequences are nested and lazily flattened.

### `normalizeResult` -- bridging AFS and arrays

One key issue in the port: when a production has `hide-tag` (raw reduction), the GLL engine returns an `AutoFlattenSeq` instead of a regular array. In Clojure, AFS implements `ISeq`, so `map`, `first`, `next` work transparently. In TypeScript, arrays and AFS are different types.

**Solution:** `cfg.ts` and `abnf.ts` call `normalizeResult()` to recursively convert AFS instances to plain arrays before processing the parse tree.

### Regex handling

Clojure (JVM) uses `Matcher.lookingAt()` which matches at the beginning of a CharSequence. ClojureScript prepends `^` to regexes. The TypeScript version:

1. Always prepends `^(?:` ... `)` to user-provided patterns in the `regexp()` combinator
2. Extracts inline flags like `(?i)` from the pattern source and moves them to `RegExp` constructor flags (JavaScript doesn't support inline flag groups inside patterns)

### Dynamic vars → Module-level variables

Clojure's `^:dynamic` vars like `*default-output-format*` and `*case-insensitive-literals*` become module-level `let` variables with exported getter/setter functions.

### `defclone` macro → Re-exports

The `defclone` macro in Clojure copies a var's value and metadata. In TypeScript this is simply a re-export:

```typescript
export { transform } from "./transform.js";
```

## What was omitted

### `defparser` macro

Clojure macro that pre-compiles grammars at macro-expansion time. TypeScript has no compile-time macros. Use `parser()` at runtime instead. For build-time optimization, grammars could be pre-compiled with a build plugin.

### Tracing (`enable-tracing!` / `disable-tracing!`)

The Clojure tracing system works by setting `TRACE` to true and recompiling the `gll` namespace so that `log` macros expand to actual println calls. This compile-time toggling has no TypeScript equivalent. A future version could add a runtime `trace` option with conditional logging.

### Visualization (`viz.clj`)

Uses the Rhizome library to render parse trees as Graphviz images. Not ported. The `span()` utility function (which extracts start/end indices from tree metadata) is preserved.

### URI slurp

The Clojure version auto-detects if a grammar string is a file URI and reads it with `slurp`. The TypeScript version only accepts grammar strings directly. Users can read files themselves with `fs.readFileSync`.

### `precompile-cljs-grammar` macro

The ABNF module uses a macro to pre-compile the ABNF meta-grammar at compile time for ClojureScript. The TypeScript version lazily initializes the ABNF parser at first use.

## Implementation order

The modules were implemented in dependency order:

1. **Foundation:** `types.ts`, `util.ts`, `print.ts`
2. **Data structures:** `auto-flatten-seq.ts`, `reduction.ts`, `failure.ts`, `combinators.ts`
3. **GLL engine:** `gll.ts` (the core -- biggest and most complex module)
4. **Grammar parsers:** `cfg.ts` (EBNF, self-bootstrapping), `abnf.ts`
5. **Post-processing:** `transform.ts`, `line-col.ts`, `repeat.ts`
6. **Public API:** `parser.ts`, `index.ts`
7. **Tests:** `parser.test.ts`

## Testing strategy

Tests were written using **Vitest**. The test suite covers 29 cases across 16 test groups, ported from the Clojure `core_test.cljc` and `grammars.cljc`. Key areas tested:

- Basic EBNF parsing (as-and-bs, regex terminals, alternative separators)
- Both output formats (hiccup and enlive)
- Content hiding and tag hiding
- Left recursion and right recursion
- Ambiguous grammars (7 parses for `S = A A; A = 'a'*`)
- Positive and negative lookahead
- Ordered choice (PEG `/`)
- Failure reporting with line/column
- Total parsing with embedded failure nodes
- Parse tree transforms (addition calculator)
- Arithmetic expressions (left-recursive with precedence)
- Span metadata and line/column annotation
- Auto-whitespace
- Case-insensitive regex
- Combinator API with `ebnf()`

## Known limitations

1. **Result deduplication uses JSON.stringify** -- for very large or deeply nested parse trees in ambiguous grammars, this could be slow. An optimization would use content-addressable hashing.
2. **No streaming/incremental parsing** -- the original doesn't support this either.
3. **ABNF support** -- the ABNF grammar parser is ported but less thoroughly tested than EBNF.
4. **No thread safety** -- the `Tramp` class uses mutable state; parsing is single-threaded (same as the original).

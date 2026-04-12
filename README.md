# instaparse (TypeScript)

_What if context-free grammars were as easy to use as regular expressions?_

A TypeScript port of [Engelberg/instaparse](https://github.com/Engelberg/instaparse) (using AI), the Clojure parser generator.

## Features

- Turns **standard EBNF or ABNF notation** for context-free grammars into an executable parser
- **No Grammar Left Behind**: works for _any_ context-free grammar, including **left-recursive**, **right-recursive**, and **ambiguous** grammars
- PEG-like syntax for **lookahead** and **negative lookahead**
- Two output formats: **hiccup** (nested arrays) and **enlive** (nested objects)
- Detailed **parse error reporting** with line and column info
- Generator-based **lazy enumeration of all parses** for ambiguous grammars
- **Total parsing** mode that embeds failure nodes in the tree
- **Combinator library** for building grammars programmatically
- Full **TypeScript types** with discriminated unions for parser combinators
- Zero runtime dependencies

## Install

```bash
npm install instaparse
```

## Quick start

```typescript
import { parser, parse, isFailure } from "instaparse";

const asAndBs = parser(`
  S = AB*
  AB = A B
  A = 'a'+
  B = 'b'+
`);

const result = parse(asAndBs, "aaaaabbbaaaabb");
// ["S",
//   ["AB", ["A", "a", "a", "a", "a", "a"], ["B", "b", "b", "b"]],
//   ["AB", ["A", "a", "a", "a", "a"], ["B", "b", "b"]]]
```

## Grammar notation

Instaparse supports most common notations for context-free grammars. Rules can be separated by `=`, `:`, `:=`, or `::=` and optionally end with `;`. Whitespace is flexible (`,` is treated as whitespace). Terminal strings use single or double quotes. Newlines are optional.

| Category        | Notations                     | Example                |
| --------------- | ----------------------------- | ---------------------- |
| Rule            | `: := ::= =`                  | `S = A`                |
| End of rule     | `; .` (optional)              | `S = A;`               |
| Alternation     | `\|`                          | `A \| B`               |
| Concatenation   | whitespace or `,`             | `A B`                  |
| Grouping        | `()`                          | `(A \| B) C`           |
| Optional        | `? []`                        | `A?` or `[A]`          |
| One or more     | `+`                           | `A+`                   |
| Zero or more    | `* {}`                        | `A*` or `{A}`          |
| String terminal | `"" ''`                       | `'a'` or `"a"`         |
| Regex terminal  | `#"" #''`                     | `#'[a-z]+'`            |
| Epsilon         | `Epsilon epsilon EPSILON eps` | `S = 'a' S \| Epsilon` |
| Comment         | `(* *)`                       | `(* comment *)`        |

## Output formats

### Hiccup (default)

Parse trees are nested arrays where the first element is the rule name:

```typescript
const p = parser("S = A B\nA = 'a'+\nB = 'b'+");
parse(p, "aaabbb");
// ["S", ["A", "a", "a", "a"], ["B", "b", "b", "b"]]
```

### Enlive

Parse trees are objects with `tag` and `content` fields:

```typescript
const p = parser("S = A B\nA = 'a'+\nB = 'b'+", {
  outputFormat: "enlive",
});
parse(p, "aaabbb");
// { tag: "S", content: [
//     { tag: "A", content: ["a", "a", "a"] },
//     { tag: "B", content: ["b", "b", "b"] }
// ]}
```

## Hiding content and tags

Angle brackets suppress content or tags from the output:

```typescript
// Hide content: <'('> hides the literal from the tree
const p1 = parser("S = <'('> A <')'>\nA = 'a'+");
parse(p1, "(aaa)");
// ["S", ["A", "a", "a", "a"]]

// Hide tag: <A> flattens children into the parent
const p2 = parser("S = <A> B\n<A> = 'a'+\nB = 'b'+");
parse(p2, "aaabbb");
// ["S", "a", "a", "a", ["B", "b", "b", "b"]]
```

## Ambiguous grammars

Use `parses()` to enumerate all valid parse trees:

```typescript
const p = parser("S = A A\nA = 'a'*");
const all = [...parses(p, "aaaaaa")];
// 7 parse trees (splitting "aaaaaa" between two A's in all ways)
```

## Lookahead

Positive lookahead (`&`) and negative lookahead (`!`) extend CFGs with PEG-like power:

```typescript
const p = parser("S = &'ab' ('a' | 'b')+");
parse(p, "ab"); // succeeds
parse(p, "ba"); // fails

const p2 = parser("S = !'ab' ('a' | 'b')+");
parse(p2, "ab"); // fails
parse(p2, "ba"); // succeeds
```

## Ordered choice (PEG `/`)

Ordered choice tries alternatives in order and commits to the first match:

```typescript
const p = parser("S = Even / Odd\nEven = 'aa'*\nOdd = 'a'+");
```

## Parse errors

Failed parses return a `Failure` object with line, column, and expected token info:

```typescript
import { isFailure, formatFailure } from "instaparse";

const p = parser("S = 'hello' 'world'");
const result = parse(p, "helloearth");
if (isFailure(result)) {
  console.log(formatFailure(result));
  // Parse error at line 1, column 6:
  // helloearth
  //      ^
  // Expected:
  // "world"
}
```

## Total parsing

When a full parse fails, total mode embeds a failure node in the tree:

```typescript
const result = parse(p, "aabbb", { total: true });
// ["S", ["A", "a", "a"], ["instaparse/failure", "bbb"]]
```

## Transforming parse trees

Apply functions to specific tags in the tree:

```typescript
const addition = parser("plus = plus <'+'> plus | num\nnum = #'[0-9]'+");
const result = transform(
  {
    num: (...digits) => parseInt(digits.join(""), 10),
    plus: (...args) => args.reduce((a, b) => a + b, 0),
  },
  parse(addition, "1+2+3"),
);
// 6
```

## Auto-whitespace

Automatically insert optional whitespace between tokens:

```typescript
const p = parser("S = 'foo' #'\\d+'", {
  autoWhitespace: "standard",
});
parse(p, "foo 123"); // succeeds
```

## Combinator API

Build grammars programmatically:

```typescript
import { parser, alt, cat, plus, string, nt, ebnf } from "instaparse";

const grammar = new Map(
  Object.entries({
    S: alt(nt("A"), nt("B")),
    ...Object.fromEntries(ebnf("A = 'a'*") as Map<string, any>),
    B: plus(string("b")),
  }),
);
const p = parser(grammar, { start: "S" });
```

## Span metadata

Every node in the parse tree has start/end index metadata:

```typescript
import { span, addLineAndColumnInfo } from "instaparse";

const tree = parse(p, "aaabbb");
span(tree); // [0, 6]

const annotated = addLineAndColumnInfo("aaabbb", tree);
// metadata now includes start-line, start-column, end-line, end-column
```

## Parse options

```typescript
parse(p, text, {
  start: "RuleName", // start from a different production
  partial: true, // accept parses that don't consume all input
  total: true, // embed failure nodes on error
  unhide: "all", // "tags" | "content" | "all" - undo hiding
  optimize: "memory", // memory-efficient strategy for repetition
});
```

## Parser options

```typescript
parser(grammar, {
  inputFormat: "ebnf", // "ebnf" (default) or "abnf"
  outputFormat: "hiccup", // "hiccup" (default) or "enlive"
  start: "RuleName", // override starting production
  stringCi: true, // treat all string literals as case-insensitive
  allowNamespacedNts: true, // allow / in non-terminal names
  autoWhitespace: "standard", // "standard", "comma", or custom parser
});
```

## API reference

### Core

| Function                         | Description                                             |
| -------------------------------- | ------------------------------------------------------- |
| `parser(spec, options?)`         | Create a parser from a grammar string or combinator map |
| `parse(parser, text, options?)`  | Parse text, return first tree or `Failure`              |
| `parses(parser, text, options?)` | Generator yielding all valid parse trees                |
| `isFailure(result)`              | Type guard: is the result a `Failure`?                  |
| `getFailure(result)`             | Extract `Failure` or return `null`                      |
| `formatFailure(failure)`         | Format a failure as a readable string                   |

### Combinators

| Function               | Grammar equivalent       |
| ---------------------- | ------------------------ |
| `string(s)`            | `'s'`                    |
| `stringCi(s)`          | Case-insensitive `'s'`   |
| `regexp(r)`            | `#'r'`                   |
| `nt(name)`             | Non-terminal reference   |
| `cat(p1, p2, ...)`     | `p1 p2 ...`              |
| `alt(p1, p2, ...)`     | `p1 \| p2 \| ...`        |
| `ord(p1, p2, ...)`     | `p1 / p2 / ...`          |
| `opt(p)`               | `p?`                     |
| `plus(p)`              | `p+`                     |
| `star(p)`              | `p*`                     |
| `rep(m, n, p)`         | `p{m,n}`                 |
| `look(p)`              | `&p`                     |
| `neg(p)`               | `!p`                     |
| `hide(p)`              | `<p>`                    |
| `hideTag(p)`           | `<rule> = ...`           |
| `Epsilon`              | Empty match              |
| `unicodeChar(lo, hi?)` | Unicode code point range |

### Utilities

| Function                           | Description                                |
| ---------------------------------- | ------------------------------------------ |
| `transform(map, tree)`             | Apply tag-keyed functions to tree nodes    |
| `span(tree)`                       | Get `[startIndex, endIndex]` from metadata |
| `addLineAndColumnInfo(text, tree)` | Annotate tree with line/column metadata    |
| `ebnf(spec)`                       | Parse EBNF into combinators                |
| `abnf(spec)`                       | Parse ABNF into combinators                |

## Differences from the Clojure version

This is a faithful port of [instaparse 1.5.0](https://github.com/Engelberg/instaparse). Key differences:

- **No `defparser` macro** -- TypeScript has no compile-time macros; use `parser()` at runtime
- **No URI slurp** -- grammars are always passed as strings, not file paths
- **No tracing** -- the Clojure tracing system (recompile-on-demand) doesn't apply
- **No visualization** -- Rhizome/Graphviz integration is not ported; `span()` is available
- **Generators instead of lazy-seq** -- `parses()` returns a `Generator` instead of a lazy sequence
- **WeakMap metadata** -- Clojure's `with-meta` is replaced by a `WeakMap`; use `span()` to access

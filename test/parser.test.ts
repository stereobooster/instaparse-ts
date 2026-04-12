import { describe, test, expect } from "vitest";
import {
  parser,
  parse,
  parses,
  isFailure,
  Failure,
  transform,
  span,
  addLineAndColumnInfo,
  ebnf,
  nt,
  alt,
  cat,
  string,
  plus,
  opt,
  look,
  hideTag,
} from "../src/index.js";
import { getMeta } from "../src/types.js";

describe("basic parsing (tutorial examples)", () => {
  const asAndBs = parser("S = AB*\nAB = A B\nA = 'a'+\nB = 'b'+");

  test("as-and-bs grammar", () => {
    const result = parse(asAndBs, "aaaaabbbaaaabb");
    expect(result).toEqual([
      "S",
      ["AB", ["A", "a", "a", "a", "a", "a"], ["B", "b", "b", "b"]],
      ["AB", ["A", "a", "a", "a", "a"], ["B", "b", "b"]],
    ]);
  });

  test("as-and-bs with regex", () => {
    const p = parser("S = AB*\nAB = A B\nA = #'a'+\nB = #'b'+");
    const result = parse(p, "aaaaabbbaaaabb");
    expect(result).toEqual([
      "S",
      ["AB", ["A", "a", "a", "a", "a", "a"], ["B", "b", "b", "b"]],
      ["AB", ["A", "a", "a", "a", "a"], ["B", "b", "b"]],
    ]);
  });

  test("as-and-bs-variation1 (no nested tags)", () => {
    const p = parser("S = AB*\nAB = 'a'+ 'b'+");
    expect(parse(p, "aaaaabbbaaaabb")).toEqual([
      "S",
      ["AB", "a", "a", "a", "a", "a", "b", "b", "b"],
      ["AB", "a", "a", "a", "a", "b", "b"],
    ]);
  });

  test("as-and-bs-variation2 (hidden tags flatten)", () => {
    const p = parser("S = ('a'+ 'b'+)*");
    expect(parse(p, "aaaaabbbaaaabb")).toEqual([
      "S",
      "a", "a", "a", "a", "a", "b", "b", "b",
      "a", "a", "a", "a", "b", "b",
    ]);
  });

  test("enlive output format", () => {
    const p = parser("S = AB*\nAB = A B\nA = 'a'+\nB = 'b'+", {
      outputFormat: "enlive",
    });
    const result = parse(p, "aaaaabbbaaaabb") as any;
    expect(result.tag).toBe("S");
    expect(result.content[0].tag).toBe("AB");
    expect(result.content[0].content[0].tag).toBe("A");
    expect(result.content[0].content[0].content).toEqual([
      "a", "a", "a", "a", "a",
    ]);
  });

  test("alternative separators", () => {
    const p = parser(
      "S:={AB}  ;\nAB ::= (A, B)\nA : \"a\" + ;\nB ='b' + ;",
    );
    const result = parse(p, "aaaaabbbaaaabb");
    expect(isFailure(result)).toBe(false);
  });
});

describe("hiding", () => {
  test("hide parens", () => {
    const p = parser(
      "paren-wrapped = <'('> seq-of-A-or-B <')'>\nseq-of-A-or-B = ('a' | 'b')*",
    );
    expect(parse(p, "(aba)")).toEqual([
      "paren-wrapped",
      ["seq-of-A-or-B", "a", "b", "a"],
    ]);
  });

  test("hide tag", () => {
    const p = parser(
      "paren-wrapped = <'('> seq-of-A-or-B <')'>\n<seq-of-A-or-B> = ('a' | 'b')*",
    );
    expect(parse(p, "(aba)")).toEqual(["paren-wrapped", "a", "b", "a"]);
  });

  test("hide both tags", () => {
    const p = parser(
      "<paren-wrapped> = <'('> seq-of-A-or-B <')'>\n<seq-of-A-or-B> = ('a' | 'b')*",
    );
    const result = parse(p, "(aba)");
    // With both tags hidden, result is a flat list
    expect(isFailure(result)).toBe(false);
  });
});

describe("left recursion", () => {
  test("left-recursive grammar parses", () => {
    const p = parser("S = S 'a' | Epsilon");
    expect(parse(p, "aaaa")).toEqual([
      "S",
      ["S", ["S", ["S", ["S"], "a"], "a"], "a"],
      "a",
    ]);
  });

  test("right-recursive grammar parses", () => {
    const p = parser("S = 'a' S | '' ");
    expect(parse(p, "aaaa")).toEqual([
      "S",
      "a",
      ["S", "a", ["S", "a", ["S", "a", ["S"]]]],
    ]);
  });
});

describe("ambiguous grammars", () => {
  test("ambiguous grammar returns multiple parses", () => {
    const p = parser("S = A A\nA = 'a'*");
    const results = [...parses(p, "aaaaaa")];
    expect(results.length).toBe(7); // 0-6 split points
  });

  test("not-ambiguous with regex", () => {
    const p = parser("S = A A\nA = #'a*'");
    const results = [...parses(p, "aaaaaa")];
    // regex is greedy so only one parse
    expect(results.length).toBe(1);
  });
});

describe("lookahead and negative lookahead", () => {
  test("lookahead example", () => {
    const p = parser("S = &'ab' ('a' | 'b')+");
    expect(parse(p, "ab")).toEqual(["S", "a", "b"]);
    expect(isFailure(parse(p, "ba"))).toBe(true);
  });

  test("negative lookahead example", () => {
    const p = parser("S = !'ab' ('a' | 'b')+");
    expect(isFailure(parse(p, "ab"))).toBe(true);
    expect(isFailure(parse(p, "ba"))).toBe(false);
  });
});

describe("ordered choice (PEG /)", () => {
  test("ordered choice basic", () => {
    const p = parser("S = Even / Odd\nEven = 'aa'*\nOdd = 'a'+");
    // Even matches "aaaa" (two 'aa'), so Odd is never tried
    const result = parse(p, "aaaa");
    expect(isFailure(result)).toBe(false);
  });

  test("ordered choice fallback", () => {
    const p = parser("S = Even / Odd\nEven = 'aa'*\nOdd = 'a'+");
    // 'aaa' - Even matches 'aa' but fails full, so Odd kicks in
    const result = parse(p, "aaa");
    expect(isFailure(result)).toBe(false);
  });
});

describe("failure reporting", () => {
  test("failure has correct index", () => {
    const p = parser("S = 'a' 'b'");
    const result = parse(p, "ac");
    expect(isFailure(result)).toBe(true);
    const f = result as Failure;
    expect(f.index).toBe(1);
  });

  test("failure has line/column", () => {
    const p = parser("S = 'hello' 'world'");
    const result = parse(p, "helloearth");
    expect(isFailure(result)).toBe(true);
    const f = result as Failure;
    expect(f.line).toBe(1);
    expect(f.column).toBe(6);
  });
});

describe("total parsing", () => {
  test("total parse embeds failure node", () => {
    const p = parser("S = 'a'+");
    const result = parse(p, "aabbb", { total: true });
    expect(isFailure(result)).toBe(false);
    expect(Array.isArray(result)).toBe(true);
    const arr = result as unknown[];
    expect(arr[0]).toBe("S");
  });
});

describe("start option", () => {
  test("parse from different start production", () => {
    const p = parser("S = A B\nA = 'a'+\nB = 'b'+");
    expect(parse(p, "aaa", { start: "A" })).toEqual(["A", "a", "a", "a"]);
    expect(parse(p, "bbb", { start: "B" })).toEqual(["B", "b", "b", "b"]);
  });
});

describe("transform", () => {
  test("addition transform", () => {
    const addition = parser("plus = plus <'+'> plus | num\nnum = #'[0-9]'+");
    const result = transform(
      {
        num: (...args: unknown[]) =>
          parseInt((args as string[]).join(""), 10),
        plus: (...args: unknown[]) =>
          (args as number[]).reduce((a, b) => a + b, 0),
      },
      parse(addition, "1+2+3+4+5"),
    );
    expect(result).toBe(15);
  });
});

describe("words-and-numbers", () => {
  test("sentence parsing", () => {
    const p = parser(
      "sentence = token (<whitespace> token)*\n<token> = word | number\nwhitespace = #'\\s+'\nword = #'[a-zA-Z]+'\nnumber = #'[0-9]+'",
    );
    const result = parse(p, "abc 123 def");
    expect(isFailure(result)).toBe(false);
    expect(result).toEqual([
      "sentence",
      ["word", "abc"],
      ["number", "123"],
      ["word", "def"],
    ]);
  });
});

describe("arithmetic", () => {
  test("arithmetic expression", () => {
    const arithmetic = parser(
      `expr = add-sub
       <add-sub> = mul-div | add | sub
       add = add-sub <'+'> mul-div
       sub = add-sub <'-'> mul-div
       <mul-div> = term | mul | div
       mul = mul-div <'*'> term
       div = mul-div <'/'> term
       <term> = number | <'('> add-sub <')'>
       number = #'[0-9]+'`,
    );
    const result = parse(arithmetic, "1+2*3");
    expect(isFailure(result)).toBe(false);
  });
});

describe("span and line-column metadata", () => {
  test("span returns correct indices", () => {
    const p = parser("S = A B\nA = 'a'+\nB = 'b'+");
    const tree = parse(p, "aaabbb");
    const s = span(tree);
    expect(s).toEqual([0, 6]);
  });

  test("line-column annotation", () => {
    const p = parser("S = A B\nA = 'a'+\nB = 'b'+");
    const tree = parse(p, "aaabbb");
    const annotated = addLineAndColumnInfo("aaabbb", tree);
    const meta = getMeta(annotated as object);
    expect(meta).toBeDefined();
    expect(meta!["instaparse.gll/start-line"]).toBe(1);
    expect(meta!["instaparse.gll/start-column"]).toBe(1);
  });
});

describe("auto-whitespace", () => {
  test("standard auto-whitespace", () => {
    const p = parser(
      "S = A B\n<A> = 'foo'\n<B> = #'\\d+'",
      { autoWhitespace: "standard" },
    );
    const result = parse(p, "foo 123");
    expect(isFailure(result)).toBe(false);
    expect(result).toEqual(["S", "foo", "123"]);
  });
});

describe("case insensitive", () => {
  test("case insensitive regexp", () => {
    const p = parser("S = #'(?i)a+'");
    expect(isFailure(parse(p, "AaA"))).toBe(false);
  });
});

describe("combinator API", () => {
  test("build parser from combinators", () => {
    const grammarMap = new Map(Object.entries({
      ...Object.fromEntries(ebnf("A = 'a'*") as Map<string, any>),
      S: alt(nt("A"), nt("B")),
      B: (ebnf("'b'+") as any),
    }));
    const p = parser(grammarMap, { start: "S" });
    expect(isFailure(parse(p, "aaa"))).toBe(false);
    expect(isFailure(parse(p, "bbb"))).toBe(false);
  });
});

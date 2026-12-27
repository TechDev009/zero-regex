import test from "node:test";
import assert from "node:assert/strict";
import { createZeroRegex, compileNfa } from "../src/index.mjs";

test("basic literals, wildcards, and empty pattern", async () => {
  const re = await createZeroRegex("h.llo");
  assert.equal(re.test("hello"), true);
  assert.equal(re.test("hallo"), true);
  assert.equal(re.test("h\nllo"), false);
  assert.equal(re.test("helo"), false);

  const empty = await createZeroRegex("");
  assert.equal(empty.test(""), true);
  assert.equal(empty.test("abc"), true);
  assert.deepEqual(empty.exec("abc"), { start: 0, end: 0, match: "" });

  const emptyAnchored = await createZeroRegex("", { anchored: true });
  assert.equal(emptyAnchored.test(""), true);
  assert.equal(emptyAnchored.test("a"), false);
});

test("anchors ^ and $ and full-match mode", async () => {
  const re = await createZeroRegex("^foo.*bar$");
  assert.equal(re.test("foobar"), true);
  assert.equal(re.test("foo123bar"), true);
  assert.equal(re.test("xfoobar"), false);
  assert.equal(re.test("foobarx"), false);
  assert.equal(re.test("foo\nbar"), false);

  const full = await createZeroRegex("[a-z]+", { anchored: true });
  assert.equal(full.test("hello"), true);
  assert.equal(full.test("hello1"), false);
  assert.equal(full.test("1hello"), false);
});

test("alternation, grouping, quantifiers, and greedy spans", async () => {
  const re = await createZeroRegex("(foo|bar|baz)+");
  assert.equal(re.test("barfoobaz"), true);
  assert.deepEqual(re.exec("---foobarbaz---"), { start: 3, end: 12, match: "foobarbaz" });

  const greedy = await createZeroRegex("(a|ab)");
  assert.deepEqual(greedy.exec("ab"), { start: 0, end: 2, match: "ab" });

  const bounded = await createZeroRegex("^\\d{2,4}-\\d{2}-\\d{2}$");
  assert.equal(bounded.test("2026-12-27"), true);
  assert.equal(bounded.test("26-12-27"), true);
  assert.equal(bounded.test("6-12-27"), false);
  assert.equal(bounded.test("20266-12-27"), false);
});

test("character classes, negation, shorthands, and escapes", async () => {
  const email = await createZeroRegex("^[\\w.+-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+$");
  assert.equal(email.test("dev+test@example.co.uk"), true);
  assert.equal(email.test("bad@"), false);
  assert.equal(email.test("no-at.com"), false);

  const neg = await createZeroRegex("^[^0-9]+$");
  assert.equal(neg.test("abc!"), true);
  assert.equal(neg.test("abc1"), false);

  const ws = await createZeroRegex("\\S+\\s+\\d+");
  assert.deepEqual(ws.exec("  id   42 ok"), { start: 2, end: 9, match: "id   42" });
});

test("matchAll finds non-overlapping matches", async () => {
  const nums = await createZeroRegex("\\d+");
  assert.deepEqual(nums.matchAll("a12 b345 c6"), [
    { start: 1, end: 3, match: "12" },
    { start: 5, end: 8, match: "345" },
    { start: 10, end: 11, match: "6" },
  ]);
});

test("UTF-8 multi-byte literals work cleanly", async () => {
  const re = await createZeroRegex("café");
  assert.equal(re.test("order a café now"), true);
  assert.deepEqual(re.exec("order a café now"), { start: 8, end: 13, match: "café" });
});

test("rejects backreferences, lookarounds, and oversized quantifiers", () => {
  assert.throws(() => compileNfa("(a)\\1"), /Backreferences/);
  assert.throws(() => compileNfa("(?=a)b"), /Unsupported group/);
  assert.throws(() => compileNfa("a{999}"), /safe unroll cap/);
});

test("SIMD prefilter handles 16-byte boundaries, tail, OR, and ranges accurately", async () => {
  const lit = await createZeroRegex("needle");
  assert.equal(lit.prefilter.mode, 1);
  for (const pad of [0, 1, 7, 14, 15, 16, 17, 31, 32, 33, 100]) {
    const s = "x".repeat(pad) + "needle" + "y".repeat(5);
    assert.deepEqual(lit.exec(s), { start: pad, end: pad + 6, match: "needle" }, `pad=${pad}`);
  }
  assert.equal(lit.test("x".repeat(100) + "needl"), false);

  const alt = await createZeroRegex("alpha|omega");
  assert.equal(alt.prefilter.mode, 2);
  assert.deepEqual(alt.matchAll("111alpha222omega333alpha"), [
    { start: 3, end: 8, match: "alpha" },
    { start: 11, end: 16, match: "omega" },
    { start: 19, end: 24, match: "alpha" },
  ]);

  const date = await createZeroRegex("\\d{4}-\\d{2}-\\d{2}");
  assert.equal(date.prefilter.mode, 3);
  assert.deepEqual(date.exec(".".repeat(19) + "2026-12-28!"), { start: 19, end: 29, match: "2026-12-28" });
  assert.equal(date.test(".".repeat(64) + "abcd-ef-gh"), false);
  // Ensure mode 3 skips non-digits strictly (not via i16x8.ne bug)
  assert.equal(date.test("a".repeat(64)), false);
  assert.equal(date.test("a".repeat(32) + "9999-12-31"), true);
});

test("catastrophic ReDoS patterns finish in milliseconds", async () => {
  const attacks = [
    ["^(a+)+$", "a".repeat(100_000) + "!"],
    ["^([a-zA-Z]+)*$", "a".repeat(100_000) + "!"],
    ["^(a|aa)+$", "a".repeat(100_000) + "b"],
    ["^(a|a?)+$", "a".repeat(50_000) + "!"],
    ["(.*a){20}$", "a".repeat(2_000) + "b"],
    ["^(([a-z])+.)+[A-Z]([a-z])+$", "a".repeat(50_000) + "!"],
  ];

  for (const [pattern, input] of attacks) {
    const re = await createZeroRegex(pattern);
    const t0 = performance.now();
    const matched = re.test(input);
    const dt = performance.now() - t0;
    assert.equal(matched, false, `Expected false for ${pattern}`);
    assert.ok(dt < 250, `Expected linear runtime <250ms for ${pattern}, got ${dt.toFixed(1)}ms`);
  }
});

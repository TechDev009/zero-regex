import { createZeroRegex, compileNfa } from "../src/index.mjs";

const paragraph =
  "The quick brown fox jumps over the lazy dog while servers log 200 OK requests in plain ASCII text. ";
const base = paragraph.repeat(1576);
const haystack = base + "contact dev+team@example.org on 2026-12-28";
const hayBytes = new TextEncoder().encode(haystack);

const noFoxBase = paragraph.replaceAll("brown fox", "brown cat").repeat(1576);
const noFoxHay = noFoxBase + "brown fox at end 2026-12-28 dev+team@example.org";
const noFoxBytes = new TextEncoder().encode(noFoxHay);

const fpHay = ("ping @user " + paragraph).repeat(1420) + "contact dev+team@example.org";
const fpBytes = new TextEncoder().encode(fpHay);

function bench(fn, iters = 300) {
  for (let i = 0; i < 30; i++) fn();
  const t0 = performance.now();
  let last;
  for (let i = 0; i < iters; i++) last = fn();
  return { ms: (performance.now() - t0) / iters, last };
}

const cases = [
  { label: "\\d{4}-\\d{2}-\\d{2}", pattern: "\\d{4}-\\d{2}-\\d{2}", str: haystack, bytes: hayBytes },
  { label: "brown fox (match at end)", pattern: "brown fox", str: noFoxHay, bytes: noFoxBytes },
  { label: "not_present_xyz", pattern: "not_present_xyz", str: haystack, bytes: hayBytes },
  {
    label: "email (clean full-scan)",
    pattern: "[\\w.+-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+",
    str: haystack,
    bytes: hayBytes,
  },
  {
    label: 'email (1,420 false "@user")',
    pattern: "[\\w.+-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+",
    str: fpHay,
    bytes: fpBytes,
  },
];

console.log("=== zero-regex Fair Full-Scan Benchmark (~156 KB, match at END) ===\n");
for (const c of cases) {
  const zr = await createZeroRegex(c.pattern);
  const info = compileNfa(c.pattern);
  const jsRe = new RegExp(c.pattern);
  const bBytes = bench(() => zr.test(c.bytes));
  const bStr = bench(() => zr.test(c.str));
  const bJs = bench(() => jsRe.test(c.str));
  console.log(`${c.label}  (len=${c.bytes.length.toLocaleString()} B, anchor=${info.anchor?.kind ?? "none"})`);
  console.log(`  zero-regex bytes: ${bBytes.ms.toFixed(4)} ms (${bBytes.last})  [${(bJs.ms / bBytes.ms).toFixed(1)}x vs JS]`);
  console.log(`  zero-regex str:   ${bStr.ms.toFixed(4)} ms (${bStr.last})  [${(bJs.ms / bStr.ms).toFixed(1)}x vs JS]`);
  console.log(`  native JS RegExp: ${bJs.ms.toFixed(4)} ms (${bJs.last})`);
  console.log("");
}

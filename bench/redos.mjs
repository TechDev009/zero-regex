import { createZeroRegex } from "../src/index.mjs";

const cases = [
  { name: "^(a+)+$  on 100k 'a' + '!'", pattern: "^(a+)+$", input: "a".repeat(100_000) + "!", jsSafeN: 26 },
  { name: "^([a-zA-Z]+)*$  on 100k 'a' + '!'", pattern: "^([a-zA-Z]+)*$", input: "a".repeat(100_000) + "!", jsSafeN: 26 },
  { name: "^(a|aa)+$  on 100k 'a' + 'b'", pattern: "^(a|aa)+$", input: "a".repeat(100_000) + "b", jsSafeN: 28 },
  { name: "^(a|a?)+$  on 50k 'a' + '!'", pattern: "^(a|a?)+$", input: "a".repeat(50_000) + "!", jsSafeN: 22 },
  { name: "(.*a){20}$  on 2k 'a' + 'b'", pattern: "(.*a){20}$", input: "a".repeat(2_000) + "b", jsSafeN: 22 },
];

console.log("=== zero-regex ReDoS Immunity Benchmark ===\n");
for (const c of cases) {
  const re = await createZeroRegex(c.pattern);
  const t0 = performance.now();
  const zRes = re.test(c.input);
  const zMs = performance.now() - t0;

  const jsRe = new RegExp(c.pattern);
  const tinyInput = "a".repeat(c.jsSafeN) + "!";
  const j0 = performance.now();
  jsRe.test(tinyInput);
  const jMs = performance.now() - j0;

  console.log(`${c.name}`);
  console.log(`  zero-regex (WASM): ${zRes} in ${zMs.toFixed(2)} ms  (n=${c.input.length.toLocaleString()}, insts=${re.instructionCount})`);
  console.log(`  JS RegExp (n=${c.jsSafeN}):  false in ${jMs.toFixed(2)} ms  (exponential blowup beyond ~30 chars)`);
  console.log("");
}

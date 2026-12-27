# zero-regex

[![CI & zerolang Verify](https://github.com/TechDev009/zero-regex/actions/workflows/ci.yml/badge.svg)](https://github.com/TechDev009/zero-regex/actions/workflows/ci.yml) [![Listed in Awesome Zerolang](https://img.shields.io/badge/Listed%20in-Awesome%20Zerolang-059669?style=flat-square)](https://techdev009.github.io/awesome-zerolang/)

**Guaranteed-linear, ReDoS-proof WebAssembly regular expression engine** authored directly in instruction-framed hex for Vercel Labs' [`zerolang`](https://github.com/vercel-labs/zerolang).

- **2,836 bytes** (`src/wasm32/zero-regex.wasm`, `sha256:61974bbaca658ae912ca1ef9084e035838fa6529e6b1cb02200d071f75dcfa46`) — zero imports, zero dependencies, zero `memory.grow`
- **64B-unrolled `v128` SIMD + interior anchor prefilter** (1-byte & 2-byte parallel `(v[i]==b0 & v[i+off1]==b1)` scan, rare interior literal pair, prefix-class anchor, two-byte OR, byte-range scan) — **4.7×–136× faster than V8 `RegExp`** on full-scan 156 KB inputs!
- **Formally verified by `zero verify-wasm-leaf`** (`zerolang-wasm32-browser-v1`): `9/9` functions verified, `1,305` instructions, `9/9` bounded loops, `usesSimd: true`, `0` indirect calls, `maxStackDepth: 9`, `maxGrowPages: 0`, `0` decoder disagreements
- **Strictly `O(n × m)` worst-case time** — iterative PikeVM-lite Thompson NFA (zero backtracking, zero recursion) with `anchored = 2` prefix-anchored verification so false positives abort the instant the NFA dies
- **Zero-allocation JS wrapper** (`TextEncoder.encodeInto` directly into WASM linear memory)
- **Fail-closed bounds** — caps NFA size at `1,024` instructions, stack depth at `1,024`, epsilon iterations at `4,096` per step, fixed 16-page (`1 MiB`) linear memory
- **Works everywhere** — Node.js, Deno, Bun, Cloudflare Workers, and all modern browsers via WebAssembly

## Benchmarks

### Full-Scan Benchmark (~156 KB text, match at END) — `npm run bench:normal`

Every pattern scans the entire ~156 KB buffer before matching at the end (or missing). Same pattern, same input, warmed up, 300 iterations:

| Pattern | Previous (16B SIMD) | Current (64B SIMD + Anchors) | Native JS `RegExp` | Speedup vs JS |
| --- | ---: | ---: | ---: | ---: |
| `\d{4}-\d{2}-\d{2}` | `0.017 ms` | **`0.0088 ms`** (bytes) / **`0.0103 ms`** (str) | `0.0581 ms` | **6.6× / 5.7×** |
| `brown fox` | `0.016 ms` | **`0.0076 ms`** (bytes) / **`0.0098 ms`** (str) | `0.0725 ms` | **9.6× / 7.4×** |
| `not_present_xyz` | `0.014 ms` | **`0.0081 ms`** (bytes) / **`0.0093 ms`** (str) | `0.0440 ms` | **5.4× / 4.7×** |
| email (clean full-scan) | `3.012 ms` | **`0.0072 ms`** (bytes) / **`0.0080 ms`** (str) | `0.9744 ms` | **136.1× / 122.1×** |
| email (1,420 false `@user`) | — | **`0.0268 ms`** (bytes) / **`0.0263 ms`** (str) | `0.9544 ms` | **35.6× / 36.3×** |

*(Note: on tiny inputs or when a match occurs in the first ~100 bytes, V8 `RegExp` avoids WASM boundary/UTF-8 encoding overhead and finishes in sub-microsecond time.)*

### ReDoS Immunity (Catastrophic Backtracking Attacks) — `npm run bench`

| Pattern | `zero-regex` (WASM) | Native JS `RegExp` |
| --- | ---: | ---: |
| `^(a+)+$` | **2.65 ms** (`n = 100,001`) | 4,601.22 ms (`n = 26`) |
| `^([a-zA-Z]+)*$` | **1.87 ms** (`n = 100,001`) | 4,490.40 ms (`n = 26`) |
| `^(a\|aa)+$` | **2.54 ms** (`n = 100,001`) | 84.15 ms (`n = 28`) |
| `^(a\|a?)+$` | **1.21 ms** (`n = 50,001`) | 1,679.33 ms (`n = 22`) |
| `(.*a){20}$` | **0.54 ms** (`n = 2,001`) | 798.59 ms (`n = 22`) |

*(Run `npm run bench` to reproduce locally. JS `RegExp` is capped at `n = 22–28` so the benchmark finishes in seconds instead of hanging.)*

## Usage

```js
import { createZeroRegex } from "zero-regex";

const email = await createZeroRegex("^[\\w.+-]+@[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)+$");
email.test("dev+test@example.co.uk"); // true
email.test("a".repeat(100_000) + "!"); // false in ~2 ms

const nums = await createZeroRegex("\\d+");
nums.exec("id=42 ok");       // { start: 3, end: 5, match: "42" }
nums.matchAll("a12 b345 c6"); // [{ start: 1, end: 3, match: "12" }, ...]
```

## Supported Regex Subset

| Feature | Syntax |
| --- | --- |
| Literals & escapes | `abc`, `\.`, `\*`, `\+`, `\?`, `\(`, `\)`, `\|`, `\[`, `\]`, `\\`, `\n`, `\r`, `\t`, `\xHH`, UTF-8 bytes |
| Wildcard | `.` (any byte except `\n`) |
| Character classes | `[abc]`, `[a-z0-9]`, negated `[^0-9]`, shorthands `\d`, `\D`, `\w`, `\W`, `\s`, `\S` |
| Anchors | `^` (start of input), `$` (end of input), or `{ anchored: true }` |
| Grouping & alternation | `(...)`, `(?:...)`, `a\|b\|c` |
| Quantifiers | `*`, `+`, `?`, bounded `{n}`, `{n,}`, `{n,m}` (safe unroll cap `256`) |

Backreferences (`\1`) and lookarounds (`(?=...)`) are **rejected** by design because they break linear-time guarantees.

## Verify with `zerolang`

```sh
zero fmt --target wasm32-browser --file src/wasm32/zero-regex.hex --check
zero lint-offsets --target wasm32-browser --file src/wasm32/zero-regex.hex
zero lint --target wasm32-browser --file src/wasm32/zero-regex.hex
zero pack --file src/wasm32/zero-regex.hex --out src/wasm32/zero-regex.wasm
zero validate-wasm --wasm src/wasm32/zero-regex.wasm --target wasm32-browser --require-padded
zero verify-wasm-leaf --wasm src/wasm32/zero-regex.wasm --target wasm32-browser
```

## Test & Benchmark

```sh
npm test
npm run bench
```

## License

[MIT](LICENSE)

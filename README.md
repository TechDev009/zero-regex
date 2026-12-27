# zero-regex

[![CI & zerolang Verify](https://github.com/TechDev009/zero-regex/actions/workflows/ci.yml/badge.svg)](https://github.com/TechDev009/zero-regex/actions/workflows/ci.yml) [![Listed in Awesome Zerolang](https://img.shields.io/badge/Listed%20in-Awesome%20Zerolang-059669?style=flat-square)](https://techdev009.github.io/awesome-zerolang/)

**Guaranteed-linear, ReDoS-proof WebAssembly regular expression engine** authored directly in instruction-framed hex for Vercel Labs' [`zerolang`](https://github.com/vercel-labs/zerolang).

- **2,064 bytes** (`src/wasm32/zero-regex.wasm`, `sha256:ad81ec93f405af44cc72bd2d5037abe0b04619da5304dd4edc5dc773617f0fd6`) — zero imports, zero dependencies, zero `memory.grow`
- **`v128` SIMD prefilter** (`i8x16.eq` + `i8x16.bitmask` + confirm byte, two-byte OR, byte-range scan) — **50× faster** on full scans and **2.1× faster than V8 `RegExp`** on 156 KB `not_present_xyz`!
- **Formally verified by `zero verify-wasm-leaf`** (`zerolang-wasm32-browser-v1`): `9/9` functions verified, `950` instructions, `8/8` bounded loops, `usesSimd: true`, `0` indirect calls, `0` decoder disagreements
- **Strictly `O(n × m)` worst-case time** — iterative PikeVM-lite Thompson NFA (zero backtracking, zero recursion)
- **Zero-allocation JS wrapper** (`TextEncoder.encodeInto` directly into WASM linear memory)
- **Fail-closed bounds** — caps NFA size at `1,024` instructions, stack depth at `1,024`, epsilon iterations at `4,096` per step, fixed 16-page (`1 MiB`) linear memory
- **Works everywhere** — Node.js, Deno, Bun, Cloudflare Workers, and all modern browsers via WebAssembly

## Benchmarks

### Normal Input (156 KB text) — SIMD Prefilter & `encodeInto`

| Pattern | Before (scalar NFA) | After (`v128` SIMD) | Native JS `RegExp` |
| --- | ---: | ---: | ---: |
| `not_present_xyz` (miss scan) | `1.221 ms` | **`0.024 ms`** (bytes) / **`0.025 ms`** (str) | `0.052 ms` |
| `brown fox` | `0.019 ms` | **`0.004 ms`** (bytes) / **`0.006 ms`** (str) | `0.0001 ms` |
| `\d{4}-\d{2}-\d{2}` | `0.018 ms` | **`0.003 ms`** (bytes) / **`0.005 ms`** (str) | `0.0003 ms` |
| email pattern | `0.020 ms` | **`0.004 ms`** (bytes) / **`0.006 ms`** (str) | `0.0008 ms` |

### ReDoS Immunity (Catastrophic Backtracking Attacks)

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

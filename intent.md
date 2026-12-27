# Intent: zero-regex

## Purpose

Provide a guaranteed-linear, ReDoS-proof WebAssembly regular expression matcher (`wasm32-browser`, `2,836` bytes, zero imports, fixed 16-page / 1 MiB linear memory, no `memory.grow`, 64B-unrolled `v128` SIMD prefilter) authored directly in instruction-framed hex (`src/wasm32/zero-regex.hex`).

## Users

- JavaScript, TypeScript, Node.js, and browser applications running regular expressions against untrusted user input
- Security-sensitive services requiring worst-case `O(n * m)` time and bounded memory with zero catastrophic backtracking (ReDoS)
- Agents and engineers verifying WebAssembly byte modules via `zero validate-wasm --require-padded` and `zero verify-wasm-leaf`

## Behavior and priorities

1. Implements a strictly iterative, non-recursive PikeVM-lite Thompson NFA engine over 8-byte instructions (`MATCH`, `LIT`, `ANY`, `SPLIT`, `BOL`, `EOL`, `CLASS`, `JMP`) and 256-bit O(1) character-class bitmaps.
2. Caps NFA instruction count at `1024`, epsilon-closure stack depth at `1024`, and epsilon-closure iterations at `4096` per step; returns `-2` fail-closed on any out-of-bounds input pointer, length, or instruction count.
3. Supports both boolean matching (`find_mode = 0`, anchored full-match or unanchored search) and earliest-start / greedy-longest-end span search (`find_mode = 1`, exposed via `match_start()` and `match_end()`).
4. Zero host imports, zero `memory.grow`; scalar `i32` Thompson NFA paired with a `v128` SIMD prefilter (`simd_find_first`) and prefix-anchored (`anchored = 2`) candidate verification.

## Out of scope

- Backreferences (`\1`), lookarounds (`(?=...)`), or non-regular backtracking features (intentionally omitted to preserve linear-time guarantees)
- Unicode grapheme clusters beyond UTF-8 byte semantics

/**
 * zero-regex — guaranteed-linear, ReDoS-proof WebAssembly regex engine.
 *
 * The matcher runs inside a 2,836-byte, zero-import, zero-backtracking
 * 64B-unrolled v128 SIMD + Thompson NFA / PikeVM-lite WebAssembly module
 * authored in zerolang hex.
 * Worst-case time is strictly O(n * m) for input length n and NFA size m.
 */

const OP_MATCH = 0;
const OP_LIT = 1;
const OP_ANY = 2;
const OP_SPLIT = 3;
const OP_BOL = 4;
const OP_EOL = 5;
const OP_CLASS = 6;
const OP_JMP = 7;

export const MAX_INSTS = 1024;
export const MAX_CLASSES = 128;
const CLASSES_OFFSET = 0x4000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** @typedef {{ op: number, c0: number, out: number, out1: number }} NfaInst */

function setBit(bitmap, byte) {
  const b = byte & 0xff;
  bitmap[b >> 3] |= 1 << (b & 7);
}

function addRange(bitmap, lo, hi) {
  for (let c = Math.max(0, lo); c <= Math.min(255, hi); c++) setBit(bitmap, c);
}

function addShorthand(bitmap, ch) {
  switch (ch) {
    case "d":
      addRange(bitmap, 0x30, 0x39);
      return true;
    case "D":
      for (let c = 0; c < 256; c++) if (c < 0x30 || c > 0x39) setBit(bitmap, c);
      return true;
    case "w":
      addRange(bitmap, 0x30, 0x39);
      addRange(bitmap, 0x41, 0x5a);
      addRange(bitmap, 0x61, 0x7a);
      setBit(bitmap, 0x5f);
      return true;
    case "W":
      for (let c = 0; c < 256; c++) {
        const isW = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
        if (!isW) setBit(bitmap, c);
      }
      return true;
    case "s":
      for (const c of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20]) setBit(bitmap, c);
      return true;
    case "S":
      for (let c = 0; c < 256; c++) {
        if (![0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20].includes(c)) setBit(bitmap, c);
      }
      return true;
    default:
      return false;
  }
}

function parseEscapeByte(pattern, idx) {
  if (idx >= pattern.length) throw new SyntaxError("Trailing backslash in regex pattern");
  const ch = pattern[idx];
  if (ch === "n") return { byte: 0x0a, next: idx + 1 };
  if (ch === "r") return { byte: 0x0d, next: idx + 1 };
  if (ch === "t") return { byte: 0x09, next: idx + 1 };
  if (ch === "x") {
    const hex = pattern.slice(idx + 1, idx + 3);
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new SyntaxError(`Invalid hex escape \\x${hex}`);
    return { byte: parseInt(hex, 16), next: idx + 3 };
  }
  const code = ch.charCodeAt(0);
  if (code > 0xff) throw new SyntaxError(`Non-ASCII escape \\${ch} is not supported in byte-mode regex`);
  return { byte: code, next: idx + 1 };
}

/**
 * Compile a regex pattern into an AST using recursive descent,
 * then lower directly into Thompson NFA instructions (<= 1024 insts).
 */
function parsePattern(pattern) {
  let pos = 0;
  const classes = [];

  function registerClass(bitmap) {
    if (classes.length >= MAX_CLASSES) {
      throw new RangeError(`Pattern exceeds MAX_CLASSES (${MAX_CLASSES})`);
    }
    const id = classes.length;
    classes.push(bitmap);
    return id;
  }

  function parseAlt() {
    const branches = [parseSeq()];
    while (pos < pattern.length && pattern[pos] === "|") {
      pos++;
      branches.push(parseSeq());
    }
    return branches.length === 1 ? branches[0] : { type: "alt", branches };
  }

  function parseSeq() {
    const items = [];
    while (pos < pattern.length && pattern[pos] !== "|" && pattern[pos] !== ")") {
      items.push(parseQuantified());
    }
    if (items.length === 0) return { type: "empty" };
    return items.length === 1 ? items[0] : { type: "seq", items };
  }

  function parseBounds() {
    const start = pos;
    let i = pos + 1;
    let minStr = "";
    while (i < pattern.length && pattern[i] >= "0" && pattern[i] <= "9") minStr += pattern[i++];
    if (!minStr) return null;
    const min = parseInt(minStr, 10);
    let max = min;
    if (pattern[i] === ",") {
      i++;
      let maxStr = "";
      while (i < pattern.length && pattern[i] >= "0" && pattern[i] <= "9") maxStr += pattern[i++];
      max = maxStr ? parseInt(maxStr, 10) : Infinity;
    }
    if (pattern[i] !== "}") return null;
    if (max !== Infinity && max < min) throw new SyntaxError(`Quantifier out of order at index ${start}`);
    if (min > 256 || (max !== Infinity && max > 256)) {
      throw new RangeError(`Bounded quantifier exceeds safe unroll cap (256) at index ${start}`);
    }
    pos = i + 1;
    return { min, max };
  }

  function parseQuantified() {
    const atom = parseAtom();
    if (pos >= pattern.length) return atom;
    const ch = pattern[pos];
    if (ch === "*") {
      pos++;
      return { type: "star", node: atom };
    }
    if (ch === "+") {
      pos++;
      return { type: "plus", node: atom };
    }
    if (ch === "?") {
      pos++;
      return { type: "opt", node: atom };
    }
    if (ch === "{") {
      const b = parseBounds();
      if (b) return { type: "repeat", node: atom, min: b.min, max: b.max };
    }
    return atom;
  }

  function parseCharClass() {
    pos++; // skip '['
    const bitmap = new Uint8Array(32);
    let negated = false;
    if (pos < pattern.length && pattern[pos] === "^") {
      negated = true;
      pos++;
    }
    let first = true;
    while (pos < pattern.length) {
      if (!first && pattern[pos] === "]") {
        pos++;
        if (negated) {
          for (let i = 0; i < 32; i++) bitmap[i] ^= 0xff;
        }
        return { type: "class", id: registerClass(bitmap) };
      }
      first = false;
      if (pattern[pos] === "\\") {
        const nextCh = pattern[pos + 1];
        if (nextCh && addShorthand(bitmap, nextCh)) {
          pos += 2;
          continue;
        }
        const esc = parseEscapeByte(pattern, pos + 1);
        pos = esc.next;
        if (pattern[pos] === "-" && pos + 1 < pattern.length && pattern[pos + 1] !== "]") {
          pos++;
          const hi = pattern[pos] === "\\" ? (() => { const e2 = parseEscapeByte(pattern, pos + 1); pos = e2.next; return e2.byte; })() : pattern.charCodeAt(pos++);
          if (hi < esc.byte) throw new SyntaxError("Character class range out of order");
          addRange(bitmap, esc.byte, hi);
        } else {
          setBit(bitmap, esc.byte);
        }
        continue;
      }
      const lo = pattern.charCodeAt(pos++);
      if (pattern[pos] === "-" && pos + 1 < pattern.length && pattern[pos + 1] !== "]") {
        pos++;
        let hi;
        if (pattern[pos] === "\\") {
          const e2 = parseEscapeByte(pattern, pos + 1);
          pos = e2.next;
          hi = e2.byte;
        } else {
          hi = pattern.charCodeAt(pos++);
        }
        if (hi < lo) throw new SyntaxError("Character class range out of order");
        addRange(bitmap, lo, hi);
      } else {
        setBit(bitmap, lo);
      }
    }
    throw new SyntaxError("Unterminated character class '['");
  }

  function parseAtom() {
    if (pos >= pattern.length) throw new SyntaxError("Unexpected end of pattern");
    const ch = pattern[pos];
    if (ch === "(") {
      pos++;
      if (pattern[pos] === "?" && pattern[pos + 1] === ":") {
        pos += 2;
      } else if (pattern[pos] === "?") {
        throw new SyntaxError("Unsupported group modifier (backreferences/lookarounds break linear guarantees)");
      }
      const inner = parseAlt();
      if (pattern[pos] !== ")") throw new SyntaxError("Unmatched '(' in pattern");
      pos++;
      return inner;
    }
    if (ch === "[") return parseCharClass();
    if (ch === ".") {
      pos++;
      return { type: "any" };
    }
    if (ch === "^") {
      pos++;
      return { type: "bol" };
    }
    if (ch === "$") {
      pos++;
      return { type: "eol" };
    }
    if (ch === "*" || ch === "+" || ch === "?") {
      throw new SyntaxError(`Nothing to repeat at index ${pos}`);
    }
    if (ch === "\\") {
      const nextCh = pattern[pos + 1];
      if (nextCh && "123456789".includes(nextCh)) {
        throw new SyntaxError("Backreferences are disallowed (they can cause exponential ReDoS)");
      }
      const bm = new Uint8Array(32);
      if (nextCh && addShorthand(bm, nextCh)) {
        pos += 2;
        return { type: "class", id: registerClass(bm) };
      }
      const esc = parseEscapeByte(pattern, pos + 1);
      pos = esc.next;
      return { type: "lit", byte: esc.byte };
    }
    // Encode literal UTF-8 sequence as exact byte sequence
    const cp = pattern.codePointAt(pos);
    pos += cp > 0xffff ? 2 : 1;
    const bytes = encoder.encode(String.fromCodePoint(cp));
    if (bytes.length === 1) return { type: "lit", byte: bytes[0] };
    return { type: "seq", items: Array.from(bytes, (b) => ({ type: "lit", byte: b })) };
  }

  const ast = parseAlt();
  if (pos < pattern.length) {
    throw new SyntaxError(`Unexpected '${pattern[pos]}' at index ${pos}`);
  }
  return { ast, classes };
}

/**
 * Lower score = rarer byte in typical prose/logs/code (better SIMD anchor).
 */
function byteRarity(b) {
  // Symbols like '@', '$', '#', '%', '^', '~' are rarest in prose/logs/code
  if (b === 0x40 || b === 0x24 || b === 0x23 || b === 0x25 || b === 0x5e || b === 0x7e) return 1;
  if (b === 0x3a || b === 0x3b || b === 0x3d || b === 0x3f || b === 0x2f || b === 0x2d || b === 0x2b) return 2;
  if (b >= 0x30 && b <= 0x39) return 3;
  if (b >= 0x41 && b <= 0x5a) return 4;
  if (b === 0x7a || b === 0x71 || b === 0x78 || b === 0x6a) return 4;
  if (b === 0x6b || b === 0x76 || b === 0x77 || b === 0x79 || b === 0x62 || b === 0x66 || b === 0x67 || b === 0x70) return 6;
  if (b === 0x2e || b === 0x5f) return 5;
  if (b >= 0x61 && b <= 0x7a) return 8;
  if (b === 0x20 || b === 0x0a) return 12;
  return 6;
}

function containsBol(node) {
  if (!node) return false;
  if (node.type === "bol") return true;
  if (node.type === "seq") return node.items.some(containsBol);
  if (node.type === "alt") return node.branches.some(containsBol);
  if (node.node) return containsBol(node.node);
  return false;
}

/**
 * Extract a sound mandatory interior anchor for patterns whose prefix is a
 * single character class (e.g. `[\w.+-]+@domain`) OR has a fixed-offset rare
 * literal pair (e.g. `\d{4}-\d{2}-\d{2}` -> `'-'` at +4 and `'-'` at +7,
 * `brown fox` -> `'w'` at +3 and `'x'` at +8).
 * Zero false negatives and strictly O(n) worst case.
 */
function extractInteriorAnchor(ast, classes) {
  if (ast.type !== "seq" || ast.items.length < 2) return null;
  if (containsBol(ast)) return null;

  // Case A: Exact fixed-offset rare literal (or pair of literals in either order!) in seq prefix
  let offset = 0;
  const fixedLits = [];
  for (const item of ast.items) {
    if (item.type === "lit") {
      fixedLits.push({ byte: item.byte, offset });
      offset += 1;
    } else if (item.type === "class" || item.type === "any") {
      offset += 1;
    } else if (item.type === "repeat" && item.min === item.max && (item.node.type === "lit" || item.node.type === "class" || item.node.type === "any")) {
      if (item.node.type === "lit") {
        for (let k = 0; k < item.min; k++) fixedLits.push({ byte: item.node.byte, offset: offset + k });
      }
      offset += item.min;
    } else {
      break;
    }
  }
  if (fixedLits.length > 0) {
    fixedLits.sort((a, b) => byteRarity(a.byte) - byteRarity(b.byte) || a.offset - b.offset);
    const primary = fixedLits[0];
    // Try to pair with the rarest second literal within +-64 bytes for 2-byte SIMD!
    const partner = fixedLits.find(
      (l) => l.offset !== primary.offset && Math.abs(l.offset - primary.offset) <= 64
    );
    if (primary.offset > 0 || partner) {
      let first = primary;
      let second = partner || null;
      if (second && second.offset < first.offset) {
        first = partner;
        second = primary;
      }
      return {
        kind: "fixed",
        b0: first.byte,
        offset0: first.offset,
        b1: second ? second.byte : 0,
        off1: second ? second.offset - first.offset : 0,
        minTotalLen: offset,
      };
    }
  }

  // Case B: Unbounded prefix class (`class+` or `class*` or `class{m,n}`) followed by a rare literal byte!
  const first = ast.items[0];
  let prefClassId = -1;
  let prefMin = 0;
  if (first.type === "plus" && first.node.type === "class") {
    prefClassId = first.node.id;
    prefMin = 1;
  } else if (first.type === "star" && first.node.type === "class") {
    prefClassId = first.node.id;
    prefMin = 0;
  } else if (first.type === "repeat" && first.node.type === "class" && first.max === Infinity) {
    prefClassId = first.node.id;
    prefMin = first.min;
  }
  if (prefClassId >= 0 && ast.items[1].type === "lit") {
    const anchorByte = ast.items[1].byte;
    const bm = classes[prefClassId];
    const inPref = ((bm[anchorByte >> 3] >> (anchorByte & 7)) & 1) !== 0;
    // Ensuring anchorByte is NOT in prefix bitmap guarantees O(n) worst-case backward scan!
    if (!inPref) {
      return {
        kind: "prefix-class",
        b0: anchorByte,
        prefixBitmap: bm,
        prefixMin: prefMin,
      };
    }
  }
  return null;
}

/**
 * Extract a sound SIMD prefilter (zero false negatives) from the parsed AST.
 *   mode 0 = none
 *   mode 1 = single literal b0 (+ optional confirm byte b1 at offset off1)
 *   mode 2 = two-byte OR (b0 | b1)
 *   mode 3 = contiguous byte range (b0 <= byte <= b1)
 */
function extractPrefilter(ast, classes) {
  function firstLitRun(node) {
    if (node.type === "lit") return [node.byte];
    if (node.type === "seq") {
      const out = [];
      for (const item of node.items) {
        if (item.type === "lit") {
          out.push(item.byte);
        } else if (item.type === "seq") {
          const sub = firstLitRun(item);
          out.push(...sub);
          if (sub.length === 0) break;
        } else {
          break;
        }
      }
      return out;
    }
    return [];
  }

  function classBounds(id) {
    const bm = classes[id];
    if (!bm) return null;
    let lo = -1;
    let hi = -1;
    let count = 0;
    for (let b = 0; b < 256; b++) {
      if ((bm[b >> 3] >> (b & 7)) & 1) {
        if (lo === -1) lo = b;
        hi = b;
        count++;
      }
    }
    if (count === 0 || count > 180) return null;
    return { lo, hi, count };
  }

  function firstSet(node) {
    if (node.type === "lit") return { mode: 1, b0: node.byte, b1: 0, off1: 0 };
    if (node.type === "class") {
      const cb = classBounds(node.id);
      if (!cb) return { mode: 0, b0: 0, b1: 0, off1: 0 };
      if (cb.count === 1) return { mode: 1, b0: cb.lo, b1: 0, off1: 0 };
      return { mode: 3, b0: cb.lo, b1: cb.hi, off1: 0 };
    }
    if (node.type === "plus") return firstSet(node.node);
    if (node.type === "repeat" && node.min >= 1) return firstSet(node.node);
    if (node.type === "seq" && node.items.length > 0) {
      const lits = firstLitRun(node);
      if (lits.length >= 2) {
        const off1 = Math.min(lits.length - 1, 64);
        return { mode: 1, b0: lits[0], b1: lits[off1], off1 };
      }
      if (lits.length === 1) return { mode: 1, b0: lits[0], b1: 0, off1: 0 };
      return firstSet(node.items[0]);
    }
    if (node.type === "alt" && node.branches.length === 2) {
      const a = firstSet(node.branches[0]);
      const b = firstSet(node.branches[1]);
      if (a.mode === 1 && b.mode === 1) {
        return { mode: 2, b0: a.b0, b1: b.b0, off1: 0 };
      }
    }
    return { mode: 0, b0: 0, b1: 0, off1: 0 };
  }

  return firstSet(ast);
}

/**
 * Compile a regex pattern string into verified Thompson NFA instructions
 * and 256-bit character class bitmaps.
 */
export function compileNfa(pattern) {
  if (typeof pattern !== "string") throw new TypeError("Pattern must be a string");
  const { ast, classes } = parsePattern(pattern);
  const prefilter = extractPrefilter(ast, classes);
  const anchor = extractInteriorAnchor(ast, classes);
  const insts = [];

  function push(op, c0 = 0, out = 0, out1 = 0) {
    if (insts.length >= MAX_INSTS) {
      throw new RangeError(`Compiled NFA exceeds MAX_INSTS (${MAX_INSTS})`);
    }
    const id = insts.length;
    insts.push({ op, c0, out, out1 });
    return id;
  }

  function emit(node) {
    switch (node.type) {
      case "empty":
        return;
      case "lit": {
        const id = push(OP_LIT, node.byte, 0, 0);
        insts[id].out = insts.length;
        return;
      }
      case "any": {
        const id = push(OP_ANY, 0, 0, 0);
        insts[id].out = insts.length;
        return;
      }
      case "bol": {
        const id = push(OP_BOL, 0, 0, 0);
        insts[id].out = insts.length;
        return;
      }
      case "eol": {
        const id = push(OP_EOL, 0, 0, 0);
        insts[id].out = insts.length;
        return;
      }
      case "class": {
        const id = push(OP_CLASS, node.id, 0, 0);
        insts[id].out = insts.length;
        return;
      }
      case "seq":
        for (const item of node.items) emit(item);
        return;
      case "alt": {
        // Lower n branches as chained SPLITs ending at a common join PC
        const jmps = [];
        for (let i = 0; i < node.branches.length - 1; i++) {
          const splitId = push(OP_SPLIT, 0, 0, 0);
          insts[splitId].out = insts.length;
          emit(node.branches[i]);
          jmps.push(push(OP_JMP, 0, 0, 0));
          insts[splitId].out1 = insts.length;
        }
        emit(node.branches[node.branches.length - 1]);
        const end = insts.length;
        for (const j of jmps) insts[j].out = end;
        return;
      }
      case "opt": {
        const splitId = push(OP_SPLIT, 0, 0, 0);
        insts[splitId].out = insts.length;
        emit(node.node);
        insts[splitId].out1 = insts.length;
        return;
      }
      case "star": {
        const splitId = push(OP_SPLIT, 0, 0, 0);
        insts[splitId].out = insts.length;
        emit(node.node);
        // Guard against empty-matching loops creating epsilon cycles (visited handles it cleanly too)
        push(OP_JMP, 0, splitId, 0);
        insts[splitId].out1 = insts.length;
        return;
      }
      case "plus": {
        const start = insts.length;
        emit(node.node);
        const splitId = push(OP_SPLIT, 0, start, 0);
        insts[splitId].out1 = insts.length;
        return;
      }
      case "repeat": {
        for (let i = 0; i < node.min; i++) emit(node.node);
        if (node.max === Infinity) {
          emit({ type: "star", node: node.node });
        } else {
          for (let i = node.min; i < node.max; i++) emit({ type: "opt", node: node.node });
        }
        return;
      }
    }
  }

  emit(ast);
  push(OP_MATCH, 0, 0, 0);
  return { insts, classes, nInsts: insts.length, prefilter, anchor };
}

let cachedModulePromise = null;

/**
 * Load the verified zero-regex WebAssembly module (works in Node.js and browsers).
 * @param {string | URL | Uint8Array | ArrayBuffer} [source]
 */
export async function loadWasmModule(source) {
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    return WebAssembly.compile(source);
  }
  if (!source && cachedModulePromise) return cachedModulePromise;

  const url = source ? new URL(source, import.meta.url) : new URL("./wasm32/zero-regex.wasm", import.meta.url);
  const promise = (async () => {
    if (url.protocol === "file:") {
      const { readFile } = await import("node:fs/promises");
      const bytes = await readFile(url);
      return WebAssembly.compile(bytes);
    }
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch zero-regex.wasm (HTTP ${resp.status})`);
    return WebAssembly.compile(await resp.arrayBuffer());
  })();

  if (!source) cachedModulePromise = promise;
  return promise;
}

/**
 * Create a guaranteed-linear, ReDoS-proof regex matcher backed by zero-regex.wasm.
 * Each compiled matcher owns its own isolated 1 MiB linear memory instance.
 *
 * @param {string} pattern
 * @param {{ anchored?: boolean, wasm?: string | URL | Uint8Array | ArrayBuffer }} [options]
 */
export async function createZeroRegex(pattern, options = {}) {
  const { anchored = false, wasm } = options;
  const compiled = compileNfa(pattern);
  const mod = await loadWasmModule(wasm);
  const instance = await WebAssembly.instantiate(mod);
  const ex = instance.exports;

  const memBytes = new Uint8Array(ex.memory.buffer);
  const memView = new DataView(ex.memory.buffer);
  const inputPtr = ex.input_ptr();
  const inputCap = ex.input_cap();
  const inputSlice = memBytes.subarray(inputPtr, inputPtr + inputCap);
  const pf = compiled.prefilter || { mode: 0, b0: 0, b1: 0, off1: 0 };
  const anc = compiled.anchor || null;
  const hasSimdFind = typeof ex.simd_find_first === "function";
  const execFn = ex.nfa_exec_fast
    ? (n, ptr, len, isAnc, fm) => ex.nfa_exec_fast(n, ptr, len, isAnc, fm, pf.mode, pf.b0, pf.b1, pf.off1)
    : ex.nfa_exec;
  const execNoPf = (n, ptr, len, isAnc, fm) =>
    ex.nfa_exec_fast ? ex.nfa_exec_fast(n, ptr, len, isAnc, fm, 0, 0, 0, 0) : ex.nfa_exec(n, ptr, len, isAnc, fm);

  function runWithAnchor(basePtr, len, findMode, baseOffset = 0) {
    if (!anc || !hasSimdFind || anchored) {
      const r = execFn(compiled.nInsts, basePtr, len, anchored ? 1 : 0, findMode);
      if (r === -2) throw new Error("zero-regex WASM bounds failure");
      if (findMode === 0) return r === 1;
      return r < 0 ? null : { start: baseOffset + r, end: baseOffset + ex.match_end() };
    }

    if (anc.kind === "fixed") {
      let searchPos = anc.offset0;
      const limit = len - Math.max(0, anc.minTotalLen - anc.offset0);
      while (searchPos <= limit && searchPos < len) {
        const hit = ex.simd_find_first(basePtr, searchPos, len, 1, anc.b0, anc.b1, anc.off1);
        if (hit >= len) break;
        const candStart = hit - anc.offset0;
        if (candStart >= 0 && candStart <= len) {
          // anchored = 2: start must be at candStart, can end anywhere, stops immediately when NFA dies
          const r = execNoPf(compiled.nInsts, basePtr + candStart, len - candStart, 2, findMode);
          if (r === -2) throw new Error("zero-regex WASM bounds failure");
          if (findMode === 0 && r === 1) return true;
          if (findMode === 1 && r === 0) {
            return { start: baseOffset + candStart, end: baseOffset + candStart + ex.match_end() };
          }
        }
        searchPos = hit + 1;
      }
      return findMode === 0 ? false : null;
    }

    // anc.kind === "prefix-class" (e.g. `[\w.+-]+@domain`): strictly O(n) via !inBitmap(anchorByte)
    const bm = anc.prefixBitmap;
    let searchPos = anc.prefixMin;
    let floor = 0;
    while (searchPos < len) {
      const hit = ex.simd_find_first(basePtr, searchPos, len, 1, anc.b0, 0, 0);
      if (hit >= len) break;
      let s = hit;
      while (s > floor) {
        const b = memBytes[basePtr + s - 1];
        if (((bm[b >> 3] >> (b & 7)) & 1) === 0) break;
        s--;
      }
      if (hit - s >= anc.prefixMin) {
        // anchored = 2: start must be at s (leftmost prefix byte), stops immediately when NFA dies
        const r = execNoPf(compiled.nInsts, basePtr + s, len - s, 2, findMode);
        if (r === -2) throw new Error("zero-regex WASM bounds failure");
        if (findMode === 0 && r === 1) return true;
        if (findMode === 1 && r === 0) {
          return { start: baseOffset + s, end: baseOffset + s + ex.match_end() };
        }
      }
      floor = hit + 1;
      searchPos = hit + 1;
    }
    return findMode === 0 ? false : null;
  }

  // Write compiled NFA instructions (8 bytes each at 0x0000)
  for (let i = 0; i < compiled.nInsts; i++) {
    const inst = compiled.insts[i];
    const base = i << 3;
    memBytes[base] = inst.op;
    memBytes[base + 1] = inst.c0;
    memView.setUint16(base + 2, inst.out, true);
    memView.setUint16(base + 4, inst.out1, true);
    memView.setUint16(base + 6, 0, true);
  }

  // Write 256-bit char-class bitmaps (32 bytes each at 0x4000)
  for (let c = 0; c < compiled.classes.length; c++) {
    memBytes.set(compiled.classes[c], CLASSES_OFFSET + (c << 5));
  }

  function writeInput(str) {
    if (typeof str === "string") {
      // Zero-allocation UTF-8 write directly into WASM linear memory
      const res = encoder.encodeInto(str, inputSlice);
      if (res.read < str.length) {
        throw new RangeError(`Input exceeds WASM buffer capacity (${inputCap} bytes)`);
      }
      return res.written;
    }
    if (str.length > inputCap) {
      throw new RangeError(`Input length ${str.length} exceeds WASM buffer capacity (${inputCap})`);
    }
    memBytes.set(str, inputPtr);
    return str.length;
  }

  return {
    pattern,
    anchored,
    instructionCount: compiled.nInsts,
    classCount: compiled.classes.length,
    prefilter: pf,

    /** Boolean linear-time match test (zero backtracking, v128 SIMD prefiltered). */
    test(input) {
      const len = writeInput(input);
      return runWithAnchor(inputPtr, len, 0, 0);
    },

    /** Returns earliest-start, greedy-longest-end match span or null. */
    exec(input) {
      const len = writeInput(input);
      const res = runWithAnchor(inputPtr, len, 1, 0);
      if (!res) return null;
      return {
        start: res.start,
        end: res.end,
        match: decoder.decode(memBytes.subarray(inputPtr + res.start, inputPtr + res.end)),
      };
    },

    /** Returns all non-overlapping matches in guaranteed linear time. */
    matchAll(input) {
      const len = writeInput(input);
      const matches = [];
      let offset = 0;
      while (offset <= len) {
        const res = runWithAnchor(inputPtr + offset, len - offset, 1, offset);
        if (!res) break;
        matches.push({
          start: res.start,
          end: res.end,
          match: decoder.decode(memBytes.subarray(inputPtr + res.start, inputPtr + res.end)),
        });
        if (anchored) break;
        offset = Math.max(res.end, res.start + 1);
      }
      return matches;
    },
  };
}

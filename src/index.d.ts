export const MAX_INSTS: number;
export const MAX_CLASSES: number;

export interface NfaInst {
  op: number;
  c0: number;
  out: number;
  out1: number;
}

export interface CompiledNfa {
  insts: NfaInst[];
  classes: Uint8Array[];
  nInsts: number;
}

export interface ZeroRegexMatch {
  start: number;
  end: number;
  match: string;
}

export interface ZeroRegexOptions {
  anchored?: boolean;
  wasm?: string | URL | Uint8Array | ArrayBuffer;
}

export interface ZeroRegexMatcher {
  readonly pattern: string;
  readonly anchored: boolean;
  readonly instructionCount: number;
  readonly classCount: number;
  test(input: string | Uint8Array): boolean;
  exec(input: string | Uint8Array): ZeroRegexMatch | null;
  matchAll(input: string | Uint8Array): ZeroRegexMatch[];
}

export function compileNfa(pattern: string): CompiledNfa;
export function loadWasmModule(source?: string | URL | Uint8Array | ArrayBuffer): Promise<WebAssembly.Module>;
export function createZeroRegex(pattern: string, options?: ZeroRegexOptions): Promise<ZeroRegexMatcher>;

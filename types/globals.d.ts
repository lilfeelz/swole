/** Injected by scripts/build.js through esbuild define. */
declare const WORKLINE_WASM: string;
declare const TS_WASM: string;
declare const SWOLE_SAMPLE: { routine: string; logs: string[] };

interface Window {
  SwoleAndroid?: {
    saveFile(name: string, text: string): void;
    openFile(): void;
  };
  __swoleImport?: (text: string) => void;
}

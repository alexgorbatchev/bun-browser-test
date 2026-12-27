declare module "istanbul-lib-instrument" {
  import type { CoverageMapData } from "istanbul-lib-coverage";

  export interface InstrumenterOptions {
    compact?: boolean;
    esModules?: boolean;
    autoWrap?: boolean;
    parserPlugins?: string[];
  }

  export interface Instrumenter {
    instrumentSync(code: string, filename: string): string;
    lastFileCoverage(): CoverageMapData[string] | undefined;
  }

  export function createInstrumenter(
    options?: InstrumenterOptions,
  ): Instrumenter;
}

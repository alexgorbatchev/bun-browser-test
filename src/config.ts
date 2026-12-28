import type { LaunchOptions } from "playwright";
import type { BrowserCommand } from "./commands";

export interface ICoverageConfig {
  /** Directory whose TypeScript/JavaScript source files are instrumented and included for zero-hit coverage. */
  root: string;
  /** Path where `coverage-final.json` is written (relative to project root or absolute). */
  outFile: string;
  /** Optional predicate to select files for instrumentation. Defaults to excluding `__tests__`, `stories`, and `types.ts`. */
  include?: (filePath: string) => boolean;
  /** Optional minimum percentage thresholds (0-100). */
  thresholds?: Partial<
    Record<"statements" | "branches" | "functions" | "lines", number>
  >;
}

export interface ISuiteConfig {
  /** Glob patterns for browser test files, relative to project root. */
  include: string[];
  /** Optional glob patterns or relative paths to exclude. */
  exclude?: string[];
  /** Optional CSS entry file compiled once via PostCSS (and `@tailwindcss/postcss` when installed). */
  css?: string;
  /** Optional test file paths (relative to project root) that run with `reducedMotion: "reduce"`. */
  reducedMotion?: string[];
  /** Exact module specifier aliases resolved relative to project root. */
  aliases?: Record<string, string>;
  /** Custom Playwright commands callable via `commands.<name>(...)` inside browser tests. */
  commands?: Record<string, BrowserCommand<never[], unknown>>;
  /** Optional source transform applied before optional Istanbul instrumentation. */
  transform?: (code: string, filePath: string) => string | Promise<string>;
  /** Optional coverage configuration used when `--coverage` is enabled. */
  coverage?: ICoverageConfig;
  /** Optional directories (relative to project root) served statically under `/<dir>/...`. */
  staticDirs?: string[];
  /** Optional setup files (relative to project root) imported before each test file. */
  setupFiles?: string[];
  /** Optional compile-time constant replacements passed to `Bun.build`. */
  define?: Record<string, string>;
  /** Optional custom HTTP request handler invoked before returning 404 from the test server. */
  fetch?: (
    req: Request,
  ) => Response | null | undefined | Promise<Response | null | undefined>;
  /** Optional browser viewport size (defaults to `1280x720`). */
  viewport?: { width: number; height: number };
  /** Optional Playwright Chromium launch options. */
  launchOptions?: LaunchOptions;
  /** Maximum parallel Chromium contexts (defaults to `clamp(4..12, floor(cpus / 2))`). */
  concurrency?: number;
}

export interface IBrowserTestConfig {
  /** Default suite name when `--suite` is omitted (defaults to the first key in `suites`). */
  defaultSuite?: string;
  /** Named browser test suites. */
  suites: Record<string, ISuiteConfig>;
}

export function defineConfig(config: IBrowserTestConfig): IBrowserTestConfig {
  return config;
}

#!/usr/bin/env bun
import { resolve } from "node:path";
import type { IBrowserTestConfig } from "./config";
import { runBrowserTests } from "./runner";

interface IParsedCliArgs {
  configPath: string;
  suite?: string | undefined;
  coverage: boolean;
  namePattern?: string | undefined;
  excludes: string[];
  filters: string[];
  help: boolean;
}

export function parseCliArgs(argv: string[]): IParsedCliArgs {
  let configPath = "browser-test.config.ts";
  let suite: string | undefined;
  let coverage = false;
  let namePattern: string | undefined;
  const excludes: string[] = [];
  const filters: string[] = [];
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--config" || arg === "-c")
      configPath = argv[++i] ?? configPath;
    else if (arg === "--suite" || arg === "-s") suite = argv[++i];
    else if (arg === "--coverage") coverage = true;
    else if (arg === "--testNamePattern" || arg === "-t")
      namePattern = argv[++i];
    else if (arg === "--exclude") {
      const value = argv[++i];
      if (value) excludes.push(value);
    } else if (arg === "--help" || arg === "-h") help = true;
    else if (!arg.startsWith("-")) filters.push(arg);
  }
  return { configPath, suite, coverage, namePattern, excludes, filters, help };
}

function printHelp() {
  console.log(`Usage: bun-browser-test [options] [file-filters...]

Options:
  -c, --config <path>          Config file path (default: browser-test.config.ts)
  -s, --suite <name>           Suite name defined in config
  --coverage                   Collect Istanbul coverage and enforce configured thresholds
  -t, --testNamePattern <re>   Only run tests matching this pattern
  --exclude <path>             Exclude a test file (repeatable)
  -h, --help                   Show this help`);
}

export async function main(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }
  const absConfig = resolve(cwd, args.configPath);
  if (!(await Bun.file(absConfig).exists())) {
    console.error(`Browser test config not found: ${absConfig}`);
    return 1;
  }
  const mod = (await import(absConfig)) as { default?: IBrowserTestConfig };
  if (!mod.default || !mod.default.suites) {
    console.error(
      `Browser test config must default-export a defineConfig({ suites: ... }) object: ${absConfig}`,
    );
    return 1;
  }
  const summary = await runBrowserTests({
    cwd,
    config: mod.default,
    suite: args.suite,
    coverage: args.coverage,
    namePattern: args.namePattern,
    excludes: args.excludes,
    filters: args.filters,
  });
  const t = summary.timingsMs;
  console.log(
    `Browser tests (${summary.suite}): ${summary.passed} passed, ${summary.failed} failed across ${summary.files} files ` +
      `(css=${(t.css / 1000).toFixed(2)}s, build=${(t.build / 1000).toFixed(2)}s, run=${(t.run / 1000).toFixed(2)}s, total=${(t.total / 1000).toFixed(2)}s)`,
  );
  if (summary.coverageFailures.length) {
    console.error(summary.coverageFailures.join("\n"));
    return 1;
  }
  return summary.failed > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}

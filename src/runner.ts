import { mkdir, realpath } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { createCoverageMap, type CoverageMapData } from "istanbul-lib-coverage";
import { createInstrumenter } from "istanbul-lib-instrument";
import postcss, { type AcceptedPlugin } from "postcss";
import { chromium, type Locator as PwLocator, type Page } from "playwright";
import type { LocatorStep } from "./browser";
import type { IBrowserTestConfig, ISuiteConfig } from "./config";
import type { ITestRunResult } from "./runtime";

const PACKAGE_SRC_DIR = import.meta.dirname;
const PACKAGE_NAME = "@alexgorbatchev/bun-browser-test";

export interface IRunBrowserTestsOptions {
  cwd?: string | undefined;
  config: IBrowserTestConfig;
  suite?: string | undefined;
  coverage?: boolean | undefined;
  namePattern?: string | undefined;
  excludes?: string[] | undefined;
  filters?: string[] | undefined;
}

export interface IBrowserTestCaseResult {
  file: string;
  name: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
  durationMs: number;
}

export interface IBrowserTestRunSummary {
  suite: string;
  files: number;
  passed: number;
  failed: number;
  results: IBrowserTestCaseResult[];
  coverageFailures: string[];
  timingsMs: { css: number; build: number; run: number; total: number };
}

function revive(v: unknown): unknown {
  if (v && typeof v === "object" && "__re" in (v as Record<string, unknown>)) {
    const r = v as { __re: string; flags: string };
    return new RegExp(r.__re, r.flags);
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = revive(val);
    return out;
  }
  return v;
}

function buildPwLocator(page: Page, steps: LocatorStep[]): PwLocator {
  let loc: Page | PwLocator = page;
  for (const step of steps) {
    if (step.type === "role")
      loc = loc.getByRole(step.role as never, revive(step.options) as never);
    else if (step.type === "text")
      loc = loc.getByText(revive(step.text) as never, step.options as never);
    else if (step.type === "label")
      loc = loc.getByLabel(revive(step.text) as never, step.options as never);
    else if (step.type === "testid") loc = loc.getByTestId(step.id);
    else if (step.type === "css") loc = loc.locator(step.selector);
    else if (step.type === "nth") loc = (loc as PwLocator).nth(step.index);
    else if (step.type === "first") loc = (loc as PwLocator).first();
    else if (step.type === "last") loc = (loc as PwLocator).last();
    else if (step.type === "filter") {
      const opts = revive(step.options) as Record<string, unknown>;
      const filterOpts: Record<string, unknown> = { ...opts };
      for (const key of ["has", "hasNot"] as const) {
        const val = opts[key] as { __locator?: LocatorStep[] } | undefined;
        if (val && typeof val === "object" && Array.isArray(val.__locator)) {
          filterOpts[key] = buildPwLocator(page, val.__locator);
        }
      }
      loc = (loc as PwLocator).filter(filterOpts as never);
    }
  }
  return loc as PwLocator;
}

async function pressKeyboardSequence(page: Page, keys: string): Promise<void> {
  const re = /\{([^}]+)\}|\[([^\]]+)\]|([^{[ ]+| )/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(keys)) !== null) {
    const token = match[1] ?? match[2];
    if (token !== undefined) {
      const repeatRelease = /^(.+)>(\d+)\/$/.exec(token);
      const repeatMatch = /^(.+)>(\d+)$/.exec(token);
      if (repeatRelease) {
        const key = repeatRelease[1]!;
        const count = Number(repeatRelease[2]);
        for (let i = 0; i < count; i++) await page.keyboard.down(key);
        await page.keyboard.up(key);
      } else if (repeatMatch) {
        const key = repeatMatch[1]!;
        const count = Number(repeatMatch[2]);
        for (let i = 0; i < count; i++) await page.keyboard.down(key);
      } else if (token.endsWith(">")) {
        await page.keyboard.down(token.slice(0, -1));
      } else if (token.startsWith("/")) {
        await page.keyboard.up(token.slice(1));
      } else {
        await page.keyboard.press(token);
      }
    } else if (match[3]) {
      await page.keyboard.type(match[3]);
    }
  }
}

async function discoverFiles(
  cwd: string,
  patterns: string[],
): Promise<string[]> {
  const found = new Set<string>();
  for (const pattern of patterns) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd })) {
      found.add(resolve(cwd, match));
    }
  }
  return [...found].sort();
}

async function loadPostCssPlugins(cwd: string): Promise<AcceptedPlugin[]> {
  try {
    const resolved = Bun.resolveSync("@tailwindcss/postcss", cwd);
    const mod = (await import(resolved)) as { default?: () => AcceptedPlugin };
    if (typeof mod.default === "function") return [mod.default()];
  } catch {
    // Tailwind PostCSS is optional; fall back to plain CSS when absent.
  }
  return [];
}

function defaultCoverageFilter(filePath: string, rootPrefix: string): boolean {
  return (
    filePath.startsWith(`${rootPrefix}/`) &&
    /\.[tj]sx?$/.test(filePath) &&
    !filePath.includes("/stories/") &&
    !filePath.includes("/__tests__/") &&
    !filePath.endsWith("/types.ts")
  );
}

function resolveSuite(
  config: IBrowserTestConfig,
  requested?: string,
): { name: string; suite: ISuiteConfig } {
  const name =
    requested ?? config.defaultSuite ?? Object.keys(config.suites)[0];
  if (!name || !config.suites[name]) {
    const available = Object.keys(config.suites).join(", ");
    throw new Error(
      `Unknown browser test suite "${requested ?? ""}". Available suites: ${available || "(none)"}`,
    );
  }
  return { name, suite: config.suites[name]! };
}

export async function runBrowserTests(
  options: IRunBrowserTestsOptions,
): Promise<IBrowserTestRunSummary> {
  const cwd = await realpath(options.cwd ?? process.cwd());
  const { name: suiteName, suite } = resolveSuite(
    options.config,
    options.suite,
  );
  const coverage = Boolean(options.coverage);
  const t0 = performance.now();

  const discovered = await discoverFiles(cwd, suite.include);
  const excludedSet = new Set<string>();
  if (suite.exclude?.length) {
    for (const file of await discoverFiles(cwd, suite.exclude))
      excludedSet.add(file);
  }
  for (const ex of options.excludes ?? []) excludedSet.add(resolve(cwd, ex));

  let testFiles = discovered.filter((f) => !excludedSet.has(f));
  if (options.filters?.length) {
    testFiles = testFiles.filter((f) =>
      options.filters!.some((flt) => f.includes(flt)),
    );
  }
  if (testFiles.length === 0) {
    throw new Error(
      `No matching browser test files found for suite "${suiteName}"`,
    );
  }

  const resolvedAliases = new Map<string, string>(
    Object.entries(suite.aliases ?? {}).map(([spec, target]) => [
      spec,
      resolve(cwd, target),
    ]),
  );
  const rewriteCssAliases = (rawCss: string): string => {
    let out = rawCss;
    for (const [spec, target] of resolvedAliases) {
      out = out
        .replaceAll(`@import "${spec}"`, `@import "${target}"`)
        .replaceAll(`@import '${spec}'`, `@import '${target}'`);
    }
    return out;
  };
  const postcssPlugins = await loadPostCssPlugins(cwd);
  const cssEntry = suite.css ? resolve(cwd, suite.css) : undefined;
  let compiledCss = "";
  if (cssEntry) {
    const cssSource = rewriteCssAliases(await Bun.file(cssEntry).text());
    compiledCss = postcssPlugins.length
      ? (await postcss(postcssPlugins).process(cssSource, { from: cssEntry }))
          .css
      : cssSource;
  }
  const tCss = performance.now();

  const coverageConfig = coverage ? suite.coverage : undefined;
  const instrumenter = coverageConfig
    ? createInstrumenter({
        compact: false,
        esModules: true,
        autoWrap: true,
        parserPlugins: ["typescript", "jsx", "decorators-legacy"],
      })
    : null;
  const coveragePrefix = coverageConfig
    ? resolve(cwd, coverageConfig.root)
    : "";
  const shouldInstrument = (filePath: string) =>
    Boolean(
      instrumenter &&
      coverageConfig &&
      (coverageConfig.include
        ? coverageConfig.include(filePath)
        : defaultCoverageFilter(filePath, coveragePrefix)),
    );

  const testFileSet = new Set(testFiles);
  const setupImports = (suite.setupFiles ?? [])
    .map((file) => `import ${JSON.stringify(resolve(cwd, file))};\n`)
    .join("");
  const reducedMotionSet = new Set(
    (suite.reducedMotion ?? []).map((p) => resolve(cwd, p)),
  );
  const urlAssets = new Map<string, string>();
  let urlAssetSeq = 0;

  const build = await Bun.build({
    entrypoints: testFiles,
    root: cwd,
    publicPath: "/",
    target: "browser",
    splitting: true,
    sourcemap: "inline",
    define: {
      "process.env.NODE_ENV": JSON.stringify("development"),
      ...suite.define,
    },
    naming: { entry: "[dir]/[name].js" },
    plugins: [
      {
        name: "bun-browser-test",
        setup(b) {
          b.onResolve(
            {
              filter: new RegExp(
                `^${PACKAGE_NAME}/(runtime|browser|react|commands)$`,
              ),
            },
            (args) => {
              const sub = args.path.slice(PACKAGE_NAME.length + 1);
              return { path: resolve(PACKAGE_SRC_DIR, `${sub}.ts`) };
            },
          );
          for (const [spec, target] of resolvedAliases) {
            const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            b.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
              path: target,
            }));
          }
          b.onResolve({ filter: /\?url$/ }, (args) => ({
            path: resolve(dirname(args.importer), args.path.slice(0, -4)),
            namespace: "url-asset",
          }));
          b.onLoad({ filter: /.*/, namespace: "url-asset" }, (args) => {
            const urlPath = `/__asset/${++urlAssetSeq}/${basename(args.path)}`;
            urlAssets.set(urlPath, args.path);
            return {
              contents: `export default ${JSON.stringify(urlPath)};`,
              loader: "js",
            };
          });
          b.onLoad({ filter: /\.css$/ }, async (args) => {
            if (cssEntry && args.path === cssEntry) {
              return { contents: "", loader: "js" };
            }
            const rawCss = rewriteCssAliases(await Bun.file(args.path).text());
            const processed = postcssPlugins.length
              ? (
                  await postcss(postcssPlugins).process(rawCss, {
                    from: args.path,
                  })
                ).css
              : rawCss;
            return {
              contents: `if (typeof document !== "undefined") { const s = document.createElement("style"); s.textContent = ${JSON.stringify(processed)}; document.head.appendChild(s); }`,
              loader: "js",
            };
          });
          b.onLoad({ filter: /\.[tj]sx?$/ }, async (args) => {
            if (testFileSet.has(args.path)) {
              const src = await Bun.file(args.path).text();
              const footer = `\nimport ${JSON.stringify(resolve(PACKAGE_SRC_DIR, "runtime.ts"))};\nimport { cleanup as __bunCleanup } from ${JSON.stringify(resolve(PACKAGE_SRC_DIR, "react.ts"))};\n(window as any).__runTestFile = (pattern?: string) => (globalThis as any).__bunRunAllTests(__bunCleanup, pattern);\n`;
              return {
                contents: setupImports + src + footer,
                loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
              };
            }
            const needsInstrument = shouldInstrument(args.path);
            if (!needsInstrument && !suite.transform) return undefined;
            let raw = await Bun.file(args.path).text();
            if (suite.transform) raw = await suite.transform(raw, args.path);
            if (needsInstrument) {
              const instrumented = instrumenter!.instrumentSync(raw, args.path);
              return {
                contents: instrumented,
                loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
              };
            }
            return {
              contents: raw,
              loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
            };
          });
        },
      },
    ],
  });
  if (!build.success) {
    throw new Error(
      `Browser test bundle failed:\n${build.logs.map((l) => l.message).join("\n")}`,
    );
  }

  const assets = new Map<string, { body: Blob; type: string }>();
  for (const out of build.outputs) {
    const name = out.path.replace(/^\.\//, "");
    assets.set(`/${name}`, { body: out, type: out.type });
  }
  const entryUrls = testFiles.map((file) => {
    const rel = file.slice(cwd.length + 1).replace(/\.tsx?$/, ".js");
    return `/${rel}`;
  });
  const tBuild = performance.now();

  const staticPrefixes = (suite.staticDirs ?? []).map((dir) => {
    const normalized = dir.replace(/^\/+|\/+$/g, "");
    return { prefix: `/${normalized}/`, absRoot: resolve(cwd, normalized) };
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/preview.css") {
        return new Response(compiledCss, {
          headers: { "content-type": "text/css" },
        });
      }
      const staticAssetPath = urlAssets.get(pathname);
      if (staticAssetPath) return new Response(Bun.file(staticAssetPath));
      if (pathname.startsWith("/run/")) {
        const idx = Number(pathname.slice(5));
        const cssTag = cssEntry
          ? `<link rel="stylesheet" href="/preview.css">`
          : "";
        const html = `<!doctype html><html><head>${cssTag}</head><body><script type="module" src="${entryUrls[idx]}"></script></body></html>`;
        return new Response(html, { headers: { "content-type": "text/html" } });
      }
      const asset = assets.get(pathname);
      if (asset)
        return new Response(asset.body, {
          headers: { "content-type": asset.type },
        });
      for (const { prefix, absRoot } of staticPrefixes) {
        if (pathname.startsWith(prefix)) {
          const candidate = resolve(cwd, pathname.slice(1));
          if (candidate.startsWith(`${absRoot}/`))
            return new Response(Bun.file(candidate));
        }
      }
      if (suite.fetch) {
        const handled = await suite.fetch(req);
        if (handled) return handled;
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const browser = await chromium.launch({
    headless: true,
    ...suite.launchOptions,
  });
  const concurrency =
    suite.concurrency ??
    Math.max(4, Math.min(12, Math.floor(availableParallelism() / 2)));
  const combinedCoverage = createCoverageMap({});
  const customCommands = suite.commands ?? {};
  const allResults: IBrowserTestCaseResult[] = [];
  let totalPass = 0;
  let totalFail = 0;
  let locSeq = 0;
  const queue = testFiles.map((file, idx) => ({ file, idx }));

  async function runItem(item: { file: string; idx: number }) {
    const context = await browser.newContext({
      viewport: suite.viewport ?? { width: 1280, height: 720 },
      reducedMotion: reducedMotionSet.has(item.file)
        ? "reduce"
        : "no-preference",
    });
    context.setDefaultTimeout(30_000);
    const page = await context.newPage();
    let cdpSession: Awaited<ReturnType<typeof context.newCDPSession>> | null =
      null;
    await page.exposeFunction(
      "__bunRpc",
      async (method: string, ...args: unknown[]) => {
        if (method === "viewport") {
          await page.setViewportSize({
            width: args[0] as number,
            height: args[1] as number,
          });
          return;
        }
        if (method === "tagLocator") {
          const loc = buildPwLocator(page, args[0] as LocatorStep[]);
          if ((await loc.count()) === 0) return null;
          const token = `loc-${++locSeq}`;
          await loc
            .first()
            .evaluate((el, t) => el.setAttribute("data-bun-loc", t), token);
          return token;
        }
        if (method === "locatorClick") {
          await buildPwLocator(page, args[0] as LocatorStep[]).click(
            args[1] as never,
          );
          return;
        }
        if (method === "locatorDblClick") {
          await buildPwLocator(page, args[0] as LocatorStep[]).dblclick(
            args[1] as never,
          );
          return;
        }
        if (method === "locatorHover") {
          await buildPwLocator(page, args[0] as LocatorStep[]).hover(
            args[1] as never,
          );
          return;
        }
        if (method === "locatorFill") {
          await buildPwLocator(page, args[0] as LocatorStep[]).fill(
            args[1] as string,
            args[2] as never,
          );
          return;
        }
        if (method === "locatorType") {
          await buildPwLocator(
            page,
            args[0] as LocatorStep[],
          ).pressSequentially(args[1] as string);
          return;
        }
        if (method === "locatorUpload") {
          const items = args[1] as (
            | { path: string }
            | { name: string; mimeType: string; base64: string }
          )[];
          const payload = items.map((entry) =>
            "path" in entry
              ? entry.path
              : {
                  name: entry.name,
                  mimeType: entry.mimeType,
                  buffer: Buffer.from(entry.base64, "base64"),
                },
          );
          await buildPwLocator(page, args[0] as LocatorStep[]).setInputFiles(
            payload as never,
          );
          return;
        }
        if (method === "keyboard") {
          await pressKeyboardSequence(page, args[0] as string);
          return;
        }
        if (method === "tab") {
          const opts = args[0] as { shift?: boolean } | undefined;
          await page.keyboard.press(opts?.shift ? "Shift+Tab" : "Tab");
          return;
        }
        if (method === "dragAndDrop") {
          await buildPwLocator(page, args[0] as LocatorStep[]).dragTo(
            buildPwLocator(page, args[1] as LocatorStep[]),
            args[2] as never,
          );
          return;
        }
        if (method === "screenshot") {
          const opts = (args[0] as Record<string, unknown> | undefined) ?? {};
          const { base64, save: _save, ...pwOpts } = opts;
          const b64 = (await page.screenshot(pwOpts as never)).toString(
            "base64",
          );
          return base64 ? { base64: b64, path: "" } : b64;
        }
        if (method === "locatorScreenshot") {
          const opts = (args[1] as Record<string, unknown> | undefined) ?? {};
          const { base64, save: _save, ...pwOpts } = opts;
          const b64 = (
            await buildPwLocator(page, args[0] as LocatorStep[]).screenshot(
              pwOpts as never,
            )
          ).toString("base64");
          return base64 ? { base64: b64, path: "" } : b64;
        }
        if (method === "command") {
          const cmd = customCommands[args[0] as string];
          if (!cmd) throw new Error(`Unknown command: ${String(args[0])}`);
          return await cmd(
            { page, iframe: page.mainFrame(), context },
            ...((args[1] as never[]) ?? []),
          );
        }
        if (method === "cdp") {
          cdpSession ??= await context.newCDPSession(page);
          return await cdpSession.send(args[0] as never, args[1] as never);
        }
        throw new Error(`Unknown RPC method: ${method}`);
      },
    );

    const rel = item.file.replace(`${cwd}/`, "");
    try {
      await page.goto(`${server.url.origin}/run/${item.idx}`);
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __runTestFile?: unknown })
            .__runTestFile === "function",
      );
      const results = (await page.evaluate(
        (pat) =>
          (
            window as unknown as {
              __runTestFile: (p?: string) => Promise<ITestRunResult[]>;
            }
          ).__runTestFile(pat),
        options.namePattern,
      )) as ITestRunResult[];
      for (const r of results) {
        allResults.push({ file: rel, ...r });
        if (r.ok) {
          totalPass++;
        } else {
          totalFail++;
          console.error(
            `✗ ${rel} > ${r.name}\n  ${r.error?.split("\n").slice(0, 3).join("\n  ")}`,
          );
        }
      }
      if (coverageConfig) {
        const fileCov = await page.evaluate(
          () =>
            (window as unknown as { __coverage__?: CoverageMapData })
              .__coverage__,
        );
        if (fileCov) combinedCoverage.merge(fileCov);
      }
    } catch (err) {
      totalFail++;
      const message = err instanceof Error ? err.message : String(err);
      allResults.push({
        file: rel,
        name: "(runner error)",
        ok: false,
        error: message,
        durationMs: 0,
      });
      console.error(`✗ ${rel} (runner error)\n  ${message}`);
    } finally {
      await context.close();
    }
  }

  try {
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (cursor < queue.length) {
          const next = queue[cursor++]!;
          await runItem(next);
        }
      }),
    );
  } finally {
    await browser.close();
    await server.stop(true);
  }

  const coverageFailures: string[] = [];
  if (coverageConfig && instrumenter) {
    const existing = new Set(combinedCoverage.files());
    for await (const rel of new Bun.Glob("**/*.{ts,tsx}").scan({
      cwd: coveragePrefix,
    })) {
      const abs = resolve(coveragePrefix, rel);
      if (existing.has(abs) || !shouldInstrument(abs)) continue;
      const raw = await Bun.file(abs).text();
      instrumenter.instrumentSync(raw, abs);
      const empty = instrumenter.lastFileCoverage();
      if (empty) combinedCoverage.merge({ [abs]: empty });
    }
    const outFile = resolve(cwd, coverageConfig.outFile);
    await mkdir(dirname(outFile), { recursive: true });
    await Bun.write(outFile, JSON.stringify(combinedCoverage.toJSON()));
    if (coverageConfig.thresholds) {
      const summary = combinedCoverage.getCoverageSummary().data;
      for (const metric of [
        "statements",
        "branches",
        "functions",
        "lines",
      ] as const) {
        const min = coverageConfig.thresholds[metric];
        if (typeof min !== "number") continue;
        const pct = summary[metric].pct;
        if (typeof pct !== "number" || pct < min) {
          coverageFailures.push(
            `${suiteName} ${metric} coverage: ${pct}% < ${min}%`,
          );
        }
      }
    }
  }

  const tDone = performance.now();
  return {
    suite: suiteName,
    files: testFiles.length,
    passed: totalPass,
    failed: totalFail,
    results: allResults,
    coverageFailures,
    timingsMs: {
      css: tCss - t0,
      build: tBuild - tCss,
      run: tDone - tBuild,
      total: tDone - t0,
    },
  };
}

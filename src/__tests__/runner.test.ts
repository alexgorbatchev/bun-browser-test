import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main, parseCliArgs } from "../cli";
import { defineConfig } from "../config";
import { runBrowserTests } from "../runner";

describe("parseCliArgs", () => {
  test("parses flags, repeatable excludes, and positional file filters", () => {
    const parsed = parseCliArgs([
      "--config",
      "custom.config.ts",
      "--suite",
      "native",
      "--coverage",
      "-t",
      "clicks",
      "--exclude",
      "a.test.tsx",
      "--exclude",
      "b.test.tsx",
      "Counter",
    ]);
    expect(parsed).toEqual({
      configPath: "custom.config.ts",
      suite: "native",
      coverage: true,
      namePattern: "clicks",
      excludes: ["a.test.tsx", "b.test.tsx"],
      filters: ["Counter"],
      help: false,
    });
  });

  test("handles help flag", () => {
    expect(parseCliArgs(["--help"]).help).toBe(true);
    expect(parseCliArgs(["-h"]).help).toBe(true);
  });
});

describe("runBrowserTests", () => {
  test("runs React tests, Tailwind CSS, custom Playwright commands, and Istanbul coverage", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "bun-browser-test-"));
    const root = join(await realpath(scratch), "project");
    const linkedRoot = join(scratch, "linked-project");
    try {
      await mkdir(root);
      await symlink(root, linkedRoot, "dir");
      await symlink(
        resolve(import.meta.dirname, "../../node_modules"),
        join(root, "node_modules"),
      );
      await Bun.write(
        join(root, "styles.css"),
        `.counter-box { padding: 12px; }\n`,
      );
      await Bun.write(
        join(root, "src/Counter.tsx"),
        `import { useState } from "react";
export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="counter-box">
      <button type="button" onClick={() => setCount((c) => c + 1)}>Increment</button>
      <span data-testid="count">Count: {count}</span>
    </div>
  );
}
`,
      );
      await Bun.write(
        join(root, "src/__tests__/Counter.test.tsx"),
        `import { describe, expect, test, vi } from "@alexgorbatchev/bun-browser-test/runtime";
import { commands, page, userEvent } from "@alexgorbatchev/bun-browser-test/browser";
import { render } from "@alexgorbatchev/bun-browser-test/react";
import { Counter } from "../Counter.tsx";

describe("Counter", () => {
  test("increments on click and applies CSS", async () => {
    await render(<Counter />);
    const btn = page.getByRole("button", { name: "Increment" });
    await expect.element(btn).toBeVisible();
    await userEvent.click(btn);
    await expect.element(page.getByTestId("count")).toHaveTextContent("Count: 1");
    const box = document.querySelector(".counter-box");
    expect(box ? getComputedStyle(box).paddingTop : "").toBe("12px");
  });

  test("invokes custom Playwright command", async () => {
    const result = await (commands as Record<string, (...args: unknown[]) => Promise<unknown>>).echo("hello");
    expect(result).toBe("echo:hello");
  });

  test("expect.poll resolves under vi.useFakeTimers", async () => {
    vi.useFakeTimers();
    try {
      let ready = false;
      Promise.resolve().then(() => {
        ready = true;
      });
      await expect.poll(() => ready).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
`,
      );

      const config = defineConfig({
        suites: {
          default: {
            include: ["src/__tests__/*.test.tsx"],
            css: "styles.css",
            commands: {
              echo: async (_ctx, value: string) => `echo:${value}`,
            },
            coverage: {
              root: "src",
              outFile: "coverage/coverage-final.json",
              thresholds: {
                statements: 90,
                branches: 90,
                functions: 90,
                lines: 90,
              },
            },
          },
        },
      });

      const summary = await runBrowserTests({
        cwd: linkedRoot,
        config,
        coverage: true,
      });
      expect(summary.failed).toBe(0);
      expect(summary.passed).toBe(3);
      expect(summary.files).toBe(1);
      expect(summary.coverageFailures).toEqual([]);

      const covFile = Bun.file(join(root, "coverage/coverage-final.json"));
      expect(await covFile.exists()).toBe(true);
      const covJson = (await covFile.json()) as Record<string, unknown>;
      expect(Object.keys(covJson)).toContain(join(root, "src/Counter.tsx"));

      const filtered = await runBrowserTests({
        cwd: linkedRoot,
        config,
        namePattern: "custom Playwright",
      });
      expect(filtered.passed).toBe(1);
      expect(filtered.failed).toBe(0);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 60_000);

  test("CLI returns 1 when config file is missing and 0 on --help", async () => {
    const root = await mkdtemp(join(tmpdir(), "bun-browser-test-cli-"));
    try {
      expect(await main(["--help"], root)).toBe(0);
      expect(await main(["--config", "missing.config.ts"], root)).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

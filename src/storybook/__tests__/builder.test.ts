import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const fixtureDirectory = join(import.meta.dir, "fixtures/preview");
const scratchDirectory = resolve(".tmp");
const ownedDirectories = new Set<string>();

async function getScratchDirectory(): Promise<string> {
  await mkdir(scratchDirectory, { recursive: true });
  const path = await mkdtemp(join(scratchDirectory, "storybook-test-"));
  ownedDirectories.add(path);
  return path;
}

afterEach(async () => {
  for (const path of ownedDirectories) {
    await rm(path, { recursive: true });
    ownedDirectories.delete(path);
  }
});

test("builds Storybook's manager and runs the styled React story through it", async () => {
  const output = await getScratchDirectory();
  const build = Bun.spawn(
    [
      process.execPath,
      "--bun",
      "run",
      "storybook",
      "build",
      "--output-dir",
      output,
    ],
    {
      cwd: fixtureDirectory,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [status, stdout, stderr] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
  ]);
  expect(status, stdout + stderr).toBe(0);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      const path = pathname === "/" ? "/index.html" : pathname;
      return new Response(Bun.file(join(output, path)));
    },
  });
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(
        new URL("?path=/story/fixture-counter--count", server.url).href,
      );
      const button = page
        .frameLocator("#storybook-preview-iframe")
        .getByRole("button", { name: "Count 1" });
      await button.waitFor({ timeout: 6000 });
      const iconWidth = await button.locator("img").evaluate(async (icon) => {
        if (!(icon instanceof HTMLImageElement))
          throw new Error("Expected an image");
        await icon.decode();
        return icon.naturalWidth;
      });
      expect(iconWidth).toBe(8);
      expect(
        await button.evaluate((element) => getComputedStyle(element).display),
      ).toBe("flex");
      const worker = await fetch(new URL("fixture-worker.js", server.url));
      expect(await worker.text()).toBe("self.postMessage('fixture');");
      await page.goto(
        new URL("?path=/docs/fixture-guide--docs", server.url).href,
      );
      await page
        .frameLocator("#storybook-preview-iframe")
        .getByRole("heading", { name: "Fixture documentation" })
        .waitFor({ timeout: 6000 });
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop(true);
  }
}, 15000);

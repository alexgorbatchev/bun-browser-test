import { watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss, { type AcceptedPlugin } from "postcss";
import { getInterpretedFile } from "storybook/internal/common";
import type { Builder } from "storybook/internal/types";
import { storybookMdxPlugin } from "./mdx";
import type { BunStorybookDevOptions } from "./preset";

type BuilderOptions = Parameters<Builder<Bun.BuildConfig>["getConfig"]>[0];
type Hook<Method extends "build" | "start"> = Builder<Bun.BuildConfig>[Method];

const ENTRY = join(import.meta.dir, "preview.js");
const RELOAD_PATH = "/__bun_storybook-reload";
const IGNORED_DIRECTORY =
  /(?:^|\/)(?:node_modules|storybook-static|dist|coverage|\.git|\.tmp|\.cache|\.state|\.workspaces)(?:\/|$)/;
let stopDevelopment: (() => void) | undefined;

function scriptValue(value: unknown): string {
  return (JSON.stringify(value) ?? "undefined").replaceAll("<", "\\u003c");
}

function resolveAnnotation(
  annotation: unknown,
  projectDirectory: string,
): string {
  const specifier =
    typeof annotation === "object" && annotation && "absolute" in annotation
      ? annotation.absolute
      : annotation;
  if (typeof specifier !== "string")
    throw new Error("Invalid Storybook preview annotation");
  return specifier.startsWith("file:")
    ? fileURLToPath(specifier)
    : Bun.resolveSync(specifier, projectDirectory);
}

const tailwind = async (
  projectDirectory: string,
): Promise<AcceptedPlugin[]> => {
  let pluginPath: string;
  try {
    pluginPath = Bun.resolveSync("@tailwindcss/postcss", projectDirectory);
  } catch {
    return [];
  }
  const { default: createTailwind } = await import(pluginPath);
  return [createTailwind()];
};

export const getConfig: Builder<Bun.BuildConfig>["getConfig"] = async (
  options,
) => {
  const { presets } = options;
  const projectDirectory = dirname(options.configDir);
  const [storyIndexGenerator, presetAnnotations, env, postcssPlugins] =
    await Promise.all([
      presets.apply("storyIndexGenerator"),
      presets.apply("previewAnnotations", [], options),
      presets.apply("env", {}),
      tailwind(projectDirectory),
    ]);
  if (!storyIndexGenerator)
    throw new Error("Storybook did not provide a story index");
  const { entries } = await storyIndexGenerator.getIndex();
  const imports = [
    ...new Set(Object.values(entries).map(({ importPath }) => importPath)),
  ];
  const extraPlugins = imports.some((path) => path.endsWith(".mdx"))
    ? [await storybookMdxPlugin(projectDirectory, presets)]
    : [];
  const localPreview = getInterpretedFile(join(options.configDir, "preview"));
  const annotations = [
    ...new Set([...presetAnnotations, ...(localPreview ? [localPreview] : [])]),
  ];
  const preview = annotations.map(
    (annotation, index) =>
      `import * as annotation${index} from ${scriptValue(resolveAnnotation(annotation, projectDirectory))};`,
  );
  const annotationList = annotations
    .map((_, index) => `annotation${index}`)
    .join(", ");
  const moduleMap = imports.map(
    (importPath) =>
      `[${scriptValue(importPath)}, () => import(${scriptValue(resolve(importPath))})]`,
  );
  const index = `
    import { createBrowserChannel, setChannel } from "storybook/internal/channels";
    import { composeConfigs, PreviewWeb } from "storybook/internal/preview-api";
    ${preview.join("\n")}
    const stories = new Map([${moduleMap.join(",")}]);
    const channel = createBrowserChannel({ page: "preview" });
    setChannel(channel);
    window.__STORYBOOK_ADDONS_CHANNEL__ = channel;
    window.__STORYBOOK_PREVIEW__ = new PreviewWeb(
      (path) => {
        const load = stories.get(path);
        if (!load) throw new Error("Story file is missing from the Bun bundle: " + path);
        return load();
      },
      () => composeConfigs([${annotationList}]),
    );
  `;
  const buildConfig: Bun.BuildConfig = {
    root: projectDirectory,
    entrypoints: [ENTRY],
    target: "browser",
    format: "esm",
    splitting: true,
    minify: options.configType === "PRODUCTION",
    sourcemap: options.configType === "PRODUCTION" ? "none" : "linked",
    naming: {
      entry: "__bun_storybook-preview-[hash].[ext]",
      chunk: "__bun_storybook-chunk-[hash].[ext]",
      asset: "__bun_storybook-asset-[hash].[ext]",
    },
    jsx: { runtime: "automatic" },
    define: Object.fromEntries(
      Object.entries(env).map(([name, value]) => [
        `process.env.${name}`,
        scriptValue(value),
      ]),
    ),
    plugins: [
      ...extraPlugins,
      {
        name: "storybook-preview",
        setup(builder) {
          builder.onLoad({ filter: /preview\.js$/ }, ({ path }) =>
            path === ENTRY ? { contents: index, loader: "js" } : undefined,
          );
          if (postcssPlugins.length) {
            builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
              const result = await postcss(postcssPlugins).process(
                await Bun.file(path).text(),
                { from: path },
              );
              return { contents: result.css, loader: "css" };
            });
          }
        },
      },
    ],
  };
  return presets.apply("bunFinal", buildConfig);
};

async function compile(
  options: BuilderOptions,
  dev?: { assetPrefix: string; reloadOnRebuild: boolean },
): Promise<Map<string, Blob>> {
  const [config, head, body, core, security, extraAssets] = await Promise.all([
    getConfig(options),
    options.presets.apply("previewHead", "", options),
    options.presets.apply("previewBody", "", options),
    options.presets.apply("core"),
    options.presets.apply("security"),
    options.presets.apply<Record<string, Blob>>("bunAssets", {}),
  ]);
  const result = await Bun.build({ ...config, throw: false });
  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join("\n");
    throw new AggregateError(
      result.logs,
      "Storybook preview build failed:\n" + messages,
    );
  }
  const assetPrefix = dev?.assetPrefix || "./";
  const assets = new Map(
    result.outputs.map((output) => [output.path.replace(/^\.?\//, ""), output]),
  );
  const scripts = result.outputs.filter(
    ({ path }) =>
      path.endsWith(".js") &&
      basename(path).startsWith("__bun_storybook-preview-"),
  );
  const css = result.outputs.filter(({ path }) => path.endsWith(".css"));
  const globals = {
    FEATURES: options.features ?? {},
    CONFIG_TYPE: options.configType,
    CHANNEL_OPTIONS: dev ? core?.channelOptions : undefined,
    INSECURE_IFRAME_MESSAGING: security?.insecureIframeMessaging,
    STORYBOOK_RENDERER: "@storybook/react",
  };
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Storybook</title>
<script>Object.assign(globalThis, ${scriptValue(globals)});</script>
${head}
${css.map((file) => `<link rel="stylesheet" href="${assetPrefix}${basename(file.path)}">`).join("\n")}
</head><body>
<div id="storybook-root"></div><div id="storybook-docs"></div>
${body}
${scripts.map((file) => `<script type="module" src="${assetPrefix}${basename(file.path)}"></script>`).join("\n")}
${dev?.reloadOnRebuild ? `<script>new EventSource("./${RELOAD_PATH.slice(1)}").onmessage = () => location.reload();</script>` : ""}
</body></html>`;
  const files = new Map<string, Blob>(assets);
  for (const [path, asset] of Object.entries(extraAssets)) {
    if (
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      files.has(path) ||
      path === "iframe.html"
    )
      throw new Error(`Invalid or duplicate Storybook asset path: ${path}`);
    files.set(path, asset);
  }
  files.set(
    "iframe.html",
    new Blob([html], { type: "text/html; charset=utf-8" }),
  );
  return files;
}

export const build: Hook<"build"> = async ({ options }) => {
  const { outputDir } = options;
  if (!outputDir)
    throw new Error("Storybook did not provide an output directory");
  const assets = await compile(options);
  await Promise.all(
    [...assets].map(async ([path, asset]) => {
      const outputPath = join(outputDir, path);
      await mkdir(dirname(outputPath), { recursive: true });
      await Bun.write(outputPath, asset);
    }),
  );
};

export const bail: Builder<Bun.BuildConfig>["bail"] = async () => {
  stopDevelopment?.();
  stopDevelopment = undefined;
};

export const start: Hook<"start"> = async ({
  options,
  router,
  server,
  startTime,
}) => {
  const devOptions = await options.presets.apply<BunStorybookDevOptions>(
    "bunDev",
    {},
  );
  const address = server.address();
  const port =
    typeof address === "object" && address ? address.port : options.port;
  const dev = {
    assetPrefix: devOptions.isolateAssetsByPort
      ? "/__storybook/" + port + "/"
      : "",
    reloadOnRebuild: devOptions.reloadOnRebuild ?? true,
  };
  let assets = await compile(options, dev);
  await options.presets.apply("bunDevMiddleware", router);
  const clients = new Set<ServerResponse>();
  let pendingBuild: ReturnType<typeof setTimeout> | undefined;
  let isBuilding = false;
  let needsBuild = false;

  async function rebuild(): Promise<void> {
    if (isBuilding) {
      needsBuild = true;
      return;
    }
    isBuilding = true;
    try {
      assets = await compile(options, dev);
      for (const client of clients) client.write("data: reload\n\n");
    } catch (error) {
      console.error(error);
    } finally {
      isBuilding = false;
      if (needsBuild) {
        needsBuild = false;
        void rebuild();
      }
    }
  }

  const watcher = watch(
    dirname(options.configDir),
    { recursive: true },
    (_, filename) => {
      if (!filename || IGNORED_DIRECTORY.test(filename)) return;
      if (pendingBuild) clearTimeout(pendingBuild);
      pendingBuild = setTimeout(() => void rebuild(), 200);
    },
  );
  stopDevelopment = () => {
    watcher.close();
    if (pendingBuild) clearTimeout(pendingBuild);
    for (const client of clients) client.end();
    clients.clear();
  };
  router.get(RELOAD_PATH, (_, response) => {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    response.write(": connected\n\n");
    clients.add(response);
    response.on("close", () => clients.delete(response));
  });
  router.get(/^\/.+$/, async (request, response, next) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const filename =
      dev.assetPrefix && path.startsWith(dev.assetPrefix)
        ? path.slice(dev.assetPrefix.length)
        : path.slice(1);
    if (
      dev.assetPrefix &&
      path === "/" + filename &&
      filename.startsWith("__bun_storybook-")
    )
      return next();
    const asset = assets.get(filename);
    if (!asset) return next();
    response.setHeader("Content-Type", asset.type);
    response.setHeader("Cache-Control", "no-store");
    response.end(Buffer.from(await asset.arrayBuffer()));
  });
  return { bail, totalTime: process.hrtime(startTime) };
};

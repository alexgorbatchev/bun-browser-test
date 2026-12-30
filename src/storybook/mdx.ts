import rehypeSlug from "rehype-slug";
import type { Builder } from "storybook/internal/types";

type BuilderOptions = Parameters<Builder<Bun.BuildConfig>["getConfig"]>[0];

interface LoaderContext {
  getOptions(): object;
  async(): (error: Error | null, code?: string) => void;
}

interface MdxLoader {
  default(this: LoaderContext, source: string): Promise<void>;
}

export async function storybookMdxPlugin(
  projectDirectory: string,
  presets: BuilderOptions["presets"],
): Promise<Bun.BunPlugin> {
  const loaderPath = Bun.resolveSync(
    "@storybook/addon-docs/mdx-loader",
    projectDirectory,
  );
  const loader: MdxLoader = await import(loaderPath);
  const options = await presets.apply("mdxLoaderOptions", {
    mdxCompileOptions: {
      rehypePlugins: [rehypeSlug],
      providerImportSource: Bun.resolveSync(
        "@storybook/addon-docs/mdx-react-shim",
        projectDirectory,
      ),
    },
  });

  return {
    name: "storybook-mdx",
    setup(builder) {
      builder.onLoad({ filter: /\.mdx$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();
        const contents = await new Promise<string>((resolve, reject) => {
          const callback = (error: Error | null, code?: string) => {
            if (error) reject(error);
            else if (code === undefined)
              reject(new Error(`No compiled MDX for ${path}`));
            else resolve(code);
          };
          const context = {
            resourcePath: path,
            getOptions: () => options,
            async: () => callback,
          };
          loader.default.call(context, source).catch(reject);
        });
        return { contents, loader: "jsx" };
      });
    },
  };
}

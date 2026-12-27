import type { BrowserContext, Frame, Page } from "playwright";

export interface IBrowserCommandContext {
  page: Page;
  iframe: Frame;
  context: BrowserContext;
}

export type BrowserCommand<
  TArgs extends unknown[] = unknown[],
  TReturn = unknown,
> = (ctx: IBrowserCommandContext, ...args: TArgs) => Promise<TReturn> | TReturn;

export type CommandFn<T> = T extends (ctx: never, ...args: infer A) => infer R
  ? (...args: A) => Promise<Awaited<R>>
  : never;

/**
 * Augment this interface in your project to type custom Playwright commands:
 *
 * ```ts
 * declare module "@alexgorbatchev/bun-browser-test/commands" {
 *   interface IBrowserCommands {
 *     emulateColorScheme: (scheme: "light" | "dark" | null) => Promise<void>;
 *   }
 * }
 * ```
 */
export interface IBrowserCommands {
  [name: string]: (...args: never[]) => Promise<unknown>;
}

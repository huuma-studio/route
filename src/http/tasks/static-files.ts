import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { App } from "../../app.ts";
import { extension } from "../../utils/file.ts";
import { debug, warn as log } from "../../utils/logger.ts";
import { mimeTypeByExtension } from "../../utils/mime-types.ts";
import type { RequestContext } from "../request.ts";
import { serveFile } from "./serve-file.ts";

const DEFAULT_DIRECTORY = "static";

// Served even though it is hidden: RFC 8615 URIs such as ACME challenges
// and `security.txt`.
const WELL_KNOWN = ".well-known";

export type StaticFilesOptions = {
  /** Stream file responses. Set false to buffer the whole file. Default: true. */
  enableResponseStreaming?: boolean;
  directory?: string;
  path?: string;
  maxAge?: number;
  /**
   * Serve hidden files and directories, whose names start with a dot, such
   * as `.env` or `.git`. `.well-known` is always served. Default: false.
   */
  dotfiles?: boolean;
};

export async function loadStaticFiles(
  app: App,
  options?: StaticFilesOptions,
): Promise<App> {
  const directory = options?.directory ?? DEFAULT_DIRECTORY;
  if (options?.path && hasPathTraversal(options.path)) {
    log(
      "HTTP CONTEXT",
      `Skipped '${filePath(directory, options.path)}', path escapes root`,
    );
    return app;
  }
  // `path` is part of the URL, so it follows the same policy as the names
  // found while loading.
  if (!options?.dotfiles && options?.path?.split("/").some(isHidden)) {
    log(
      "HTTP CONTEXT",
      `Skipped '${filePath(directory, options.path)}', a hidden path`,
    );
    return app;
  }
  let rootReal: string;
  try {
    rootReal = await realpath(directory);
  } catch {
    log(
      "HTTP CONTEXT",
      `No routes from the '${filePath(directory, options?.path)}' directory loaded!`,
    );
    return app;
  }
  await loadDirectory(app, { ...options, directory }, rootReal, []);
  return app;
}

async function loadDirectory(
  app: App,
  options: StaticFilesOptions & { directory: string },
  rootReal: string,
  ancestors: string[],
): Promise<void> {
  const { directory } = options;
  const current = filePath(directory, options.path);
  let files;
  let real: string;
  try {
    // A symlink can point outside the static root or back to an ancestor.
    real = await realpath(current);
    if (!isWithinRoot(rootReal, real)) {
      log(
        "HTTP CONTEXT",
        `Skipped '${current}', resolves outside the static root`,
      );
      return;
    }
    if (!options.dotfiles && isHiddenTarget(rootReal, real)) {
      debug("HTTP CONTEXT", `Skipped '${current}', resolves to a hidden path`);
      return;
    }
    if (ancestors.includes(real)) {
      log("HTTP CONTEXT", `Skipped '${current}', a directory loop`);
      return;
    }
    files = await readdir(current, { withFileTypes: true });
  } catch {
    log("HTTP CONTEXT", `No routes from the '${current}' directory loaded!`);
    return;
  }

  for (const file of files) {
    const path = options.path ? `${options.path}/${file.name}` : file.name;
    if (!options.dotfiles && isHidden(file.name)) {
      debug(
        "HTTP CONTEXT",
        `Skipped '${filePath(directory, path)}', a hidden file`,
      );
      continue;
    }
    try {
      const target = filePath(directory, path);
      // Symlinks must resolve inside the static root and obey the dotfile policy.
      if (file.isSymbolicLink()) {
        const entryReal = await realpath(target);
        if (!isWithinRoot(rootReal, entryReal)) {
          log(
            "HTTP CONTEXT",
            `Skipped '${target}', resolves outside the static root`,
          );
          continue;
        }
        if (!options.dotfiles && isHiddenTarget(rootReal, entryReal)) {
          debug(
            "HTTP CONTEXT",
            `Skipped '${target}', resolves to a hidden path`,
          );
          continue;
        }
      }
      // Follow symlinks to tell files and directories apart.
      const isDirectory = file.isSymbolicLink()
        ? (await stat(target)).isDirectory()
        : file.isDirectory();
      if (isDirectory) {
        await loadDirectory(app, { ...options, path }, rootReal, [
          ...ancestors,
          real,
        ]);
      } else {
        registerStaticFiles(app, {
          enableResponseStreaming: options.enableResponseStreaming,
          directory,
          path,
          maxAge: options.maxAge,
          dotfiles: options.dotfiles,
        });
      }
    } catch (err: unknown) {
      // One file, such as a broken symlink, doesn't stop the others.
      log(
        "HTTP CONTEXT",
        `No route for '${filePath(directory, path)}' loaded: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

interface RegisterStaticFileOptions {
  enableResponseStreaming?: boolean;
  directory: string;
  path: string;
  maxAge?: number;
  dotfiles?: boolean;
}

export function registerStaticFiles(
  app: App,
  options: RegisterStaticFileOptions,
): App {
  if (hasPathTraversal(options.path)) {
    throw new RangeError(
      `Static file path '${options.path}' must stay within '${options.directory}'`,
    );
  }
  const file = filePath(options.directory, options.path);
  const handler = (ctx: RequestContext) =>
    serveFile(ctx.request, file, {
      contentType:
        mimeTypeByExtension(extension(options.path))?.type ||
        "application/octet-stream",
      streaming: options.enableResponseStreaming,
      maxAge: options.maxAge,
      root: options.directory,
      dotfiles: options.dotfiles,
    });
  const route = routePath(options.path);
  app.get(route, handler);
  app.head(route, handler);
  return app;
}

/**
 * The route pattern that matches exactly the request path of a file: encoded
 * like a request URL, with URLPattern syntax (`:`, `*`, `+`, `(`, ...) escaped.
 */
export function routePath(path: string): string {
  // The URL parser would remove spaces at the end and tabs and newlines
  // anywhere, so these are encoded first, like the other control characters.
  const encoded = `/${path}`.replace(
    /[\x00-\x20%?#\\]/g,
    (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
  const { pathname } = new URL(encoded, "http://localhost");
  return pathname.replace(/[:*+?(){}\\]/g, "\\$&");
}

function isHidden(name: string): boolean {
  return (
    name.startsWith(".") && name !== "." && name !== ".." && name !== WELL_KNOWN
  );
}

function isWithinRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function isHiddenTarget(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return Boolean(rel) && rel.split(sep).some(isHidden);
}

function hasPathTraversal(path: string): boolean {
  return (
    path.startsWith("/") ||
    path.startsWith("\\") ||
    path.split(/[\\/]/).includes("..")
  );
}

function filePath(directory: string, path?: string): string {
  return path ? `${directory}/${path}` : directory;
}

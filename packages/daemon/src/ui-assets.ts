// Serves the built UI for GET /ui and /ui/* — the one daemon route
// reachable with no credential at all, since these files carry no
// project data (CSP keeps the page itself from doing anything a third
// party could exploit). Still path-traversal-hardened: the requested
// path is attacker-controlled.
//
// A compiled binary serves the copy embedded in it at build time
// (ui-embedded.generated.ts, written by scripts/embed-ui.ts); a source
// checkout serves packages/ui/dist from disk. If a source checkout has no
// dist/ yet (the UI hasn't been built), /ui serves a plain instructional
// page instead of a crash or a confusing 404. A compiled binary never
// serves that page: the compile fails when the UI was not embedded. See
// docs/decisions.md.

import { existsSync, statSync } from "node:fs";
import { posix, resolve, sep } from "node:path";
import { isShippedExecutable } from "@context-fern/core";

// packages/daemon/src/ui-assets.ts -> packages/ui/dist
function defaultDistDir(): string {
  return resolve(import.meta.dir, "../../ui/dist");
}

/** True inside a `bun build --compile` executable, where `import.meta.dir` is a virtual path (`/$bunfs/root`, or `B:\~BUN\root` on Windows). */
function isCompiledBinary(): boolean {
  return (
    /(^|[\\/])(\$bunfs|~BUN)([\\/]|$)/.test(import.meta.dir) ||
    isShippedExecutable(process.execPath)
  );
}

type EmbeddedFiles = ReadonlyMap<string, Uint8Array>;

let embedded: Promise<EmbeddedFiles> | undefined;

/** The files embedded at build time, decoded once. The import has no fallback on purpose: bundling without ui-embedded.generated.ts fails the compile. */
function loadEmbedded(): Promise<EmbeddedFiles> {
  embedded ??= import("./ui-embedded.generated").then(
    ({ EMBEDDED_UI }) =>
      new Map(
        Object.entries(EMBEDDED_UI).map(([path, base64]) => [
          path,
          Buffer.from(base64, "base64"),
        ]),
      ),
  );
  return embedded;
}

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function contentTypeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot === -1 ? "" : path.slice(dot);
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function securityHeaders(isHtml: boolean): Record<string, string> {
  return {
    ...(isHtml ? { "content-security-policy": CSP } : {}),
    "x-content-type-options": "nosniff",
  };
}

const NOT_BUILT_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>fern ui</title></head>
<body><p>fern ui hasn't been built yet. Run <code>bun run build</code> in packages/ui, then restart the daemon.</p></body>
</html>`;

/**
 * Resolves a requested /ui path to a real file under DIST_DIR, or null
 * if it doesn't exist or would escape DIST_DIR. Backslashes are treated
 * as path separators (a Windows filesystem does too, even though the
 * URL spec doesn't), and any leading absolute-looking segment (a
 * leading `/`, `//server/share`, or a drive letter like `C:`) is
 * stripped before resolving — `path.resolve()` treats an absolute
 * second argument as overriding the base entirely, which would
 * otherwise let a crafted path skip the containment check below rather
 * than merely fail it. The containment check (is the resolved path
 * still inside DIST_DIR) is what actually rejects `..`, encoded
 * traversal (`%2e%2e`, `%2f`), and every combination of the two, since
 * it doesn't matter how a path got outside — only whether it ended up
 * there.
 */
function requestedRelPath(pathname: string): string | null {
  const withoutPrefix = pathname.replace(/^\/ui\/?/, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutPrefix);
  } catch {
    return null; // malformed percent-encoding
  }
  const normalizedSeparators = decoded.replace(/\\/g, "/");
  const stripped = normalizedSeparators.replace(/^([a-zA-Z]:)?\/+/, "");
  return stripped || "index.html";
}

function resolveAssetPath(pathname: string, distDir: string): string | null {
  const relPath = requestedRelPath(pathname);
  if (relPath === null) return null;
  const resolved = resolve(distDir, relPath);
  const distWithSep = distDir.endsWith(sep) ? distDir : distDir + sep;
  if (resolved !== distDir && !resolved.startsWith(distWithSep)) return null;
  return resolved;
}

/**
 * Serves from the files embedded in a compiled binary. A path is looked up in
 * a fixed map, so it cannot reach disk; `..` segments are refused anyway.
 */
export function serveEmbeddedUi(
  pathname: string,
  files: EmbeddedFiles,
): Response {
  const relPath = requestedRelPath(pathname);
  const key = relPath === null ? null : posix.normalize(relPath);
  const bytes =
    key === null || key === ".." || key.startsWith("../")
      ? undefined
      : files.get(key);
  if (!bytes) return new Response("not found", { status: 404 });
  // A Uint8Array is a valid body at run time; the lib typings only know ArrayBuffer-backed ones.
  return new Response(bytes as ConstructorParameters<typeof Response>[0], {
    headers: {
      "content-type": contentTypeFor(key as string),
      ...securityHeaders((key as string).endsWith(".html")),
    },
  });
}

/** `distDir` defaults to the embedded UI in a compiled binary and to the real packages/ui/dist in a source checkout; tests pass a directory to exercise "not built yet" and traversal cases against a controlled one, independent of whatever actually happens to be built in this checkout. */
export async function serveUiAsset(
  pathname: string,
  distDir?: string,
): Promise<Response> {
  if (distDir === undefined && isCompiledBinary()) {
    return serveEmbeddedUi(pathname, await loadEmbedded());
  }
  const dir = distDir ?? defaultDistDir();
  if (distDir === undefined && !existsSync(dir)) {
    // Not detected as compiled and no dist/ beside the source: a compiled
    // binary whose path looked unfamiliar still has its embedded copy. A
    // source checkout has no such module, and gets the placeholder below.
    const files = await loadEmbedded().catch(() => undefined);
    if (files) return serveEmbeddedUi(pathname, files);
  }
  return serveFromDisk(pathname, dir);
}

function serveFromDisk(pathname: string, distDir: string): Response {
  if (!existsSync(distDir)) {
    return new Response(NOT_BUILT_HTML, { headers: securityHeaders(true) });
  }

  const resolved = resolveAssetPath(pathname, distDir);
  if (!resolved || !existsSync(resolved) || !statSync(resolved).isFile()) {
    return new Response("not found", { status: 404 });
  }

  const isHtml = resolved.endsWith(".html");
  return new Response(Bun.file(resolved), {
    headers: {
      "content-type": contentTypeFor(resolved),
      ...securityHeaders(isHtml),
    },
  });
}

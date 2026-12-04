// The one check that `fern ui` has a real UI, run against a daemon started by
// a shipped binary (scripts/smoke-test.ts on the compiled file,
// scripts/registry-e2e.ts on the registry install). Node built-ins and the
// global fetch only, so registry-e2e.ts stays dependency-free.
//
// A status code alone proves nothing: the daemon answers 200 for its
// "not built yet" page too (that is how a release shipped without a UI
// and passed every check). So this reads the page and every script and
// stylesheet it names.

/** Plain text that appears only in the "not built yet" page (packages/daemon/src/ui-assets.ts). */
const PLACEHOLDER_TEXT = "hasn't been built yet";
const MIN_ASSET_BYTES = 1000;

/** Returns what is wrong with the UI served at `origin`, or an empty list. `summary` gets one line per asset that passed. */
export async function checkUiContent(
  origin: string,
  summary: string[] = [],
): Promise<string[]> {
  const problems: string[] = [];
  const get = (path: string) =>
    fetch(`${origin}${path}`, { signal: AbortSignal.timeout(10_000) });

  let page: Response;
  try {
    page = await get("/ui");
  } catch (err) {
    return [`/ui: could not be fetched (${(err as Error).message})`];
  }
  const html = await page.text();
  if (page.status !== 200) problems.push(`/ui: http ${page.status}`);
  if (!(page.headers.get("content-type") ?? "").includes("text/html")) {
    problems.push(`/ui: content-type ${page.headers.get("content-type")}`);
  }
  if (
    !(page.headers.get("content-security-policy") ?? "").includes(
      "default-src 'self'",
    )
  ) {
    problems.push("/ui: no content-security-policy header");
  }
  if (html.includes(PLACEHOLDER_TEXT)) {
    problems.push("/ui: serves the 'not built yet' placeholder, not the UI");
  }
  if (!html.includes('id="root"')) problems.push('/ui: no id="root"');
  if (!html.includes("<title>Context Fern</title>")) {
    problems.push("/ui: title is not <title>Context Fern</title>");
  }

  const assets = [
    ...html.matchAll(/(?:src|href)="(\/ui\/[^"]+\.(?:js|css))"/g),
  ].map((m) => m[1] as string);
  for (const kind of ["js", "css"]) {
    if (!assets.some((a) => a.endsWith(`.${kind}`))) {
      problems.push(`/ui: index.html names no .${kind} file`);
    }
  }
  const fonts = new Set<string>();
  for (const path of assets) {
    const res = await get(path);
    const body = await res.arrayBuffer();
    const type = res.headers.get("content-type") ?? "";
    const wanted = path.endsWith(".js") ? "javascript" : "text/css";
    if (res.status !== 200) problems.push(`${path}: http ${res.status}`);
    else if (res.headers.get("x-content-type-options") !== "nosniff") {
      problems.push(`${path}: no x-content-type-options: nosniff`);
    } else if (!type.includes(wanted)) {
      problems.push(`${path}: content-type ${type}, expected ${wanted}`);
    } else if (body.byteLength < MIN_ASSET_BYTES) {
      problems.push(`${path}: only ${body.byteLength} bytes`);
    } else summary.push(`${path} ${body.byteLength} bytes ${type}`);
    if (path.endsWith(".css")) {
      const css = new TextDecoder().decode(body);
      for (const m of css.matchAll(/url\(["']?(\/ui\/[^)"']+)["']?\)/g)) {
        fonts.add(m[1] as string);
      }
    }
  }
  // The fonts the stylesheet loads: a 404 here leaves the page in fallback fonts.
  for (const path of fonts) {
    const res = await get(path);
    const bytes = (await res.arrayBuffer()).byteLength;
    if (res.status !== 200 || bytes < MIN_ASSET_BYTES) {
      problems.push(`${path}: http ${res.status}, ${bytes} bytes`);
    } else summary.push(`${path} ${bytes} bytes`);
  }
  return problems;
}

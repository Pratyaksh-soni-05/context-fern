// The shipped-artifact check must fail on the "not built yet" page even though
// the daemon answers it with a 200: that is how a release shipped without a UI
// and passed every check. Run against throwaway servers, not a real daemon.

import { afterEach, expect, test } from "bun:test";
import { checkUiContent } from "../scripts/ui-content-check";

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));

const JS = `${"x".repeat(2000)}`;
const INDEX =
  '<title>Context Fern</title><script type="module" src="/ui/assets/a.js"></script><link rel="stylesheet" href="/ui/assets/a.css"><div id="root"></div>';
const PLACEHOLDER =
  "<title>fern ui</title><p>fern ui hasn't been built yet. Run bun run build.</p>";

function serve(routes: Record<string, () => Response>): string {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) =>
      routes[new URL(req.url).pathname]?.() ??
      new Response("nope", { status: 404 }),
  });
  return `http://127.0.0.1:${server.port}`;
}

const html =
  (body: string, csp: string | null = "default-src 'self'") =>
  () =>
    new Response(body, {
      headers: {
        "content-type": "text/html",
        ...(csp ? { "content-security-policy": csp } : {}),
      },
    });
const asset =
  (type: string, body = JS) =>
  () =>
    new Response(body, {
      headers: { "content-type": type, "x-content-type-options": "nosniff" },
    });

test("rejects a page without the content-security-policy header", async () => {
  const origin = serve({
    "/ui": html(INDEX, null),
    "/ui/assets/a.js": asset("text/javascript"),
    "/ui/assets/a.css": asset("text/css"),
  });
  expect((await checkUiContent(origin)).join("\n")).toContain(
    "no content-security-policy header",
  );
});

test("reports a daemon that cannot be reached as a problem, not a crash", async () => {
  const origin = serve({});
  server?.stop(true);
  expect((await checkUiContent(origin)).join("\n")).toContain(
    "could not be fetched",
  );
});

test("accepts a real UI", async () => {
  const summary: string[] = [];
  const origin = serve({
    "/ui": html(INDEX),
    "/ui/assets/a.js": asset("text/javascript; charset=utf-8"),
    "/ui/assets/a.css": asset("text/css; charset=utf-8"),
  });
  expect(await checkUiContent(origin, summary)).toEqual([]);
  expect(summary).toHaveLength(2);
});

test("rejects the placeholder page although it is a 200", async () => {
  const origin = serve({ "/ui": html(PLACEHOLDER) });
  const problems = await checkUiContent(origin);
  expect(problems.join("\n")).toContain("placeholder");
  expect(problems.join("\n")).toContain('no id="root"');
});

test("rejects an asset the page names that is missing, too small or the wrong type", async () => {
  const origin = serve({
    "/ui": html(INDEX),
    "/ui/assets/a.js": asset("text/html", JS),
    "/ui/assets/a.css": asset("text/css", "a{}"),
  });
  const text = (await checkUiContent(origin)).join("\n");
  expect(text).toContain("/ui/assets/a.js: content-type text/html");
  expect(text).toContain("/ui/assets/a.css: only 3 bytes");
});

test("rejects a stylesheet font that 404s", async () => {
  const origin = serve({
    "/ui": html(INDEX),
    "/ui/assets/a.js": asset("text/javascript"),
    "/ui/assets/a.css": asset(
      "text/css",
      `@font-face{src:url(/ui/fonts/f.woff2)}${"/**/".repeat(400)}`,
    ),
  });
  expect((await checkUiContent(origin)).join("\n")).toContain(
    "/ui/fonts/f.woff2: http 404",
  );
});

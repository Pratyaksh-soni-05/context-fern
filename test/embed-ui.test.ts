// scripts/embed-ui.ts is what makes a compile fail when the UI was not built:
// it must refuse a missing, empty or fake dist, and produce a module that
// round-trips the real files byte for byte.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveEmbeddedUi } from "../packages/daemon/src/ui-assets";

const script = join(import.meta.dir, "../scripts/embed-ui.ts");
let scratch: string | undefined;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

function run(dist: string) {
  scratch ??= mkdtempSync(join(tmpdir(), "fern embed-ui test "));
  const out = join(scratch, "embedded.generated.ts");
  const r = Bun.spawnSync(
    [process.execPath, script, "--dist", dist, "--out", out],
    { stdout: "pipe", stderr: "pipe" },
  );
  return { code: r.exitCode, err: r.stderr.toString(), out };
}

function dist(files: Record<string, string>): string {
  scratch = mkdtempSync(join(tmpdir(), "fern embed-ui test "));
  const d = join(scratch, "dist");
  for (const [path, body] of Object.entries(files)) {
    const full = join(d, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  }
  mkdirSync(d, { recursive: true });
  return d;
}

const INDEX =
  '<title>Context Fern</title><script src="/ui/assets/a.js"></script><link href="/ui/assets/a.css"><div id="root"></div>';

test("fails when dist does not exist", () => {
  scratch = mkdtempSync(join(tmpdir(), "fern embed-ui test "));
  const r = run(join(scratch, "nope"));
  expect(r.code).toBe(1);
  expect(r.err).toContain("does not exist");
});

test("fails when dist is empty", () => {
  const r = run(dist({}));
  expect(r.code).toBe(1);
  expect(r.err).toContain("is empty");
});

test("fails when index.html is not a built UI", () => {
  const r = run(dist({ "index.html": "<p>hi</p>" }));
  expect(r.code).toBe(1);
  expect(r.err).toContain("not a built UI");
});

test("fails when a script the index names is missing", () => {
  const r = run(dist({ "index.html": INDEX, "assets/a.css": "body{}" }));
  expect(r.code).toBe(1);
  expect(r.err).toContain("/ui/assets/a.js");
});

test("writes a module that serves every file byte for byte", async () => {
  const files = {
    "index.html": INDEX,
    "assets/a.js": "console.log('é')",
    "assets/a.css": "body{}",
    "fonts/f.woff2": "\u0000\u0001binary",
  };
  const r = run(dist(files));
  expect(r.code).toBe(0);
  const { EMBEDDED_UI } = (await import(r.out)) as {
    EMBEDDED_UI: Record<string, string>;
  };
  expect(Object.keys(EMBEDDED_UI).sort()).toEqual(Object.keys(files).sort());
  const map = new Map(
    Object.entries(EMBEDDED_UI).map(([p, b]) => [p, Buffer.from(b, "base64")]),
  );
  for (const [path, body] of Object.entries(files)) {
    const res = serveEmbeddedUi(`/ui/${path}`, map);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString("utf-8")).toBe(body);
  }
});

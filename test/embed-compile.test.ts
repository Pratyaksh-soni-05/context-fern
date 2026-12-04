// The build-failure guarantee: bundling ui-assets.ts without the generated UI
// module fails, so a compiled binary can never fall back to the placeholder.
// Compiles a copy of ui-assets.ts inside the repo's (ignored) dist/ folder, so
// the result does not depend on whether a local build left the module behind.

import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const src = join(root, "packages/daemon/src");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const STUB_PAGE = "<title>embedded stub</title>";

function compile(withModule: boolean, entry = 'import "./ui-assets";\n') {
  mkdirSync(join(root, "dist"), { recursive: true });
  dir = mkdtempSync(join(root, "dist", "embed-compile-"));
  copyFileSync(join(src, "ui-assets.ts"), join(dir, "ui-assets.ts"));
  if (withModule) {
    const page = Buffer.from(STUB_PAGE).toString("base64");
    writeFileSync(
      join(dir, "ui-embedded.generated.ts"),
      `export const EMBEDDED_UI: Record<string, string> = { "index.html": "${page}" };\n`,
    );
  }
  writeFileSync(join(dir, "entry.ts"), entry);
  const out = join(dir, process.platform === "win32" ? "out.exe" : "out");
  const r = Bun.spawnSync(
    [
      process.execPath,
      "build",
      join(dir, "entry.ts"),
      "--compile",
      "--outfile",
      out,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  return { code: r.exitCode, err: r.stderr.toString(), out };
}

test("a compile without the embedded UI module fails", () => {
  const r = compile(false);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("ui-embedded.generated");
}, 120_000);

test("the same compile succeeds once the module exists", () => {
  expect(compile(true).code).toBe(0);
}, 120_000);

// The running binary, not just the build: a real compiled executable asked for
// /ui serves the embedded page and never the "not built yet" placeholder, with
// no packages/ui/dist beside it.
test("a running compiled binary serves the embedded UI, never the placeholder", () => {
  const built = compile(
    true,
    'import { serveUiAsset } from "./ui-assets";\n' +
      'const res = await serveUiAsset("/ui");\n' +
      "console.log(`${res.status} ${await res.text()}`);\n",
  );
  expect(built.code).toBe(0);
  const ran = Bun.spawnSync([built.out], { stdout: "pipe", stderr: "pipe" });
  const out = ran.stdout.toString();
  expect(ran.exitCode).toBe(0);
  expect(out).toContain(`200 ${STUB_PAGE}`);
  expect(out).not.toContain("built yet");
}, 120_000);

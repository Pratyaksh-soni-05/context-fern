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

function compile(withModule: boolean) {
  mkdirSync(join(root, "dist"), { recursive: true });
  dir = mkdtempSync(join(root, "dist", "embed-compile-"));
  copyFileSync(join(src, "ui-assets.ts"), join(dir, "ui-assets.ts"));
  if (withModule) {
    writeFileSync(
      join(dir, "ui-embedded.generated.ts"),
      "export const EMBEDDED_UI: Record<string, string> = {};\n",
    );
  }
  writeFileSync(join(dir, "entry.ts"), 'import "./ui-assets";\n');
  const r = Bun.spawnSync(
    [
      process.execPath,
      "build",
      join(dir, "entry.ts"),
      "--compile",
      "--outfile",
      join(dir, "out"),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  return { code: r.exitCode, err: r.stderr.toString() };
}

test("a compile without the embedded UI module fails", () => {
  const r = compile(false);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("ui-embedded.generated");
});

test("the same compile succeeds once the module exists", () => {
  expect(compile(true).code).toBe(0);
});

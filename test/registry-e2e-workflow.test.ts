// The registry-e2e workflow installs from the real registries and must never
// be able to publish, read a secret, or run on anything but a manual dispatch.
// This pins that, so a later edit cannot quietly widen it.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLI_BINARY_NAME,
  CLI_NAME,
  CONFIG_DIR,
  ENV_PREFIX,
  NPM_PACKAGE,
  PYPI_PACKAGE,
} from "../packages/core/src/brand";

const read = (f: string) =>
  readFileSync(join(import.meta.dir, "../.github/workflows", f), "utf-8");
const yml = read("registry-e2e.yml");
// the workflows that already use actions the repository allows
const existing = `${read("release.yml")}
${read("ci.yml")}`;

// the commands and settings that could publish, authenticate or write
const FORBIDDEN = [
  "write-all",
  ": write",
  "secrets: inherit",
  "curl",
  "wget",
  "npm publish",
  "uv publish",
  "twine",
  "npm dist-tag",
  "dist-tag add",
  "npm login",
  "NODE_AUTH_TOKEN",
  "NPM_TOKEN",
  "gh release",
  "gh api",
  "gh attestation",
  "git push",
  "id-token",
  "secrets.",
  "vars.",
  "environment:",
  "workflow_call",
  "pull_request",
  "schedule:",
  "workflow_run",
  "push:",
];

const D = "$"; // keeps the expression syntax out of lint's template-string check

function jobsSection(): string {
  return yml.slice(yml.indexOf("\njobs:\n"));
}

test("it runs only when started by hand", () => {
  const on = yml.slice(yml.indexOf("\non:\n"), yml.indexOf("\npermissions:"));
  expect(on).toContain("workflow_dispatch:");
  expect(on.match(/^ {2}[a-z_]+:/gm)).toEqual(["  workflow_dispatch:"]);
});

test("it cannot publish, authenticate or read a secret", () => {
  // comments may name the things it does not do; the code may not
  const code = yml
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
  for (const bad of FORBIDDEN) expect(code).not.toContain(bad);
});

test("the token is read-only everywhere: contents: read and nothing else", () => {
  // every occurrence, whatever its form: "permissions:" alone on its line
  // (a block follows), never an inline value such as write-all
  const all = yml
    .split("\n")
    .filter((l) => l.trim().startsWith("permissions:"));
  expect(all.length).toBe(3); // the workflow and both jobs
  for (const l of all) expect(l.trim()).toBe("permissions:");
  const blocks = [...yml.matchAll(/^( *)permissions:\n((?:\1 +.+\n)+)/gm)];
  expect(blocks.length).toBe(3);
  for (const [, , body] of blocks)
    expect(
      body
        ?.trim()
        .split("\n")
        .map((l) => l.trim()),
    ).toEqual(["contents: read"]);
  expect(yml).toMatch(/^permissions:\n {2}contents: read\n/m);
});

test("it uses only actions the other workflows already use, pinned to the same commits", () => {
  const uses = (t: string) =>
    new Set([...t.matchAll(/uses: (\S+@[0-9a-f]{40})/g)].map((m) => m[1]));
  const mine = uses(yml);
  expect(mine.size).toBeGreaterThan(0);
  const allowed = uses(existing);
  for (const u of mine) expect(allowed.has(u)).toBe(true);
  // and nothing is referenced by a tag or a branch
  expect(
    [...yml.matchAll(/uses: (\S+)/g)].every((m) =>
      /@[0-9a-f]{40}$/.test(m[1] ?? ""),
    ),
  ).toBe(true);
});

test("the input reaches a script only through the environment, never the shell text", () => {
  // the only places the inputs appear: the env lines that hand them to a script
  // and the Python job's condition (a comparison, never run as text)
  const allowed = new Set([
    `SPEC: ${D}{{ inputs.spec }}`,
    `INDEX: ${D}{{ inputs.index }}`,
    `if: ${D}{{ inputs.index == 'pypi' || inputs.spec == 'rc' || contains(inputs.spec, '-rc.') }}`,
  ]);
  for (const line of yml.split("\n")) {
    if (!line.includes("inputs.")) continue;
    expect(allowed.has(line.trim())).toBe(true);
  }
  // no run: step (a one-liner or a block, to its last indented line) holds an expression
  const lines = yml.split("\n");
  let runBlocks = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^( *)(?:- )?run:/.exec(lines[i] ?? "");
    if (!m) continue;
    runBlocks++;
    const indent = (m[1] ?? "").length;
    let block = lines[i] ?? "";
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j] ?? "";
      if (l.trim() !== "" && l.length - l.trimStart().length <= indent) break;
      block += `\n${l}`;
    }
    expect(block).not.toContain(`${D}{{`);
  }
  expect(runBlocks).toBe(4);
});

test("the npm job covers all four launch platforms and the Python job covers Linux and Windows", () => {
  const jobs = jobsSection();
  const npm = jobs.slice(jobs.indexOf("\n  npm:"), jobs.indexOf("\n  python:"));
  for (const os of [
    "windows-latest",
    "ubuntu-24.04",
    "ubuntu-24.04-arm",
    "macos-latest",
  ])
    expect(npm).toContain(os);
  expect(npm).toContain("scripts/registry-e2e.ts");
  expect(npm).toContain("--shell /bin/zsh");
  const pypi = jobs.slice(jobs.indexOf("\n  python:"));
  expect(pypi).toContain("os: [ubuntu-24.04, windows-latest]");
  // both ways of installing run the same script, with the index handed over
  expect(pypi).toContain('--via pip --index "$INDEX"');
  expect(pypi).toContain('--via uvx --index "$INDEX"');
  expect(pypi).toContain("astral-sh/setup-uv@");
  // the install itself is in the script: TestPyPI with pypi.org for the
  // dependencies, or the real index
  const script = readFileSync(
    join(import.meta.dir, "../scripts/registry-e2e.ts"),
    "utf-8",
  );
  expect(script).toContain("https://test.pypi.org/simple/");
  expect(script).toContain("https://pypi.org/simple/");
  expect(script).toContain("unsafe-best-match");
  expect(script).toContain('"uvx"');
});

test("the index input offers TestPyPI (the default) and the real PyPI, nothing else", () => {
  const on = yml.slice(yml.indexOf("\non:\n"), yml.indexOf("\npermissions:"));
  const block = /\n {6}index:\n((?: {8}.+\n)+)/.exec(on)?.[1] ?? "";
  expect(block).toContain("default: testpypi");
  expect(block).toContain("type: choice");
  expect([...block.matchAll(/^ {10}- (\S+)$/gm)].map((m) => m[1])).toEqual([
    "testpypi",
    "pypi",
  ]);
});

test("the script that runs on the runner is dependency-free and publishes nothing", () => {
  const script = readFileSync(
    join(import.meta.dir, "../scripts/registry-e2e.ts"),
    "utf-8",
  );
  const imports = [...script.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  expect(imports.length).toBeGreaterThan(0);
  // Node built-ins, plus the one shared UI check, which has no imports of its own.
  for (const i of imports)
    expect(i?.startsWith("node:") || i === "./ui-content-check").toBe(true);
  const uiCheck = readFileSync(
    join(import.meta.dir, "../scripts/ui-content-check.ts"),
    "utf-8",
  );
  expect(uiCheck).not.toMatch(/^import |from "/m);
  const code = script
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  for (const bad of ["npm publish", "npm dist-tag", "uv publish", "twine"])
    expect(code).not.toContain(bad);
  // the input is checked before it is used
  expect(script).toContain("A-Za-z0-9");
});

// The script stays on Node built-ins, so it cannot import brand.ts and writes
// the names out. This is the one place that proves they still agree with it.
test("the names the script and the workflow hard-code equal brand.ts", () => {
  const readSrc = (p: string) =>
    readFileSync(join(import.meta.dir, "..", p), "utf-8");
  const script = readSrc("scripts/registry-e2e.ts");
  const pack = readSrc("scripts/pack-npm.ts");
  const code = (t: string) =>
    t
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("#"))
      .join("\n");
  const names = (t: string) =>
    new Set(
      [...code(t).matchAll(/@?context-fern(?:-[a-z]+)?\b/g)].map((m) => m[0]),
    );
  // every spelling of the product name the files use is one brand.ts defines
  const known = new Set([
    NPM_PACKAGE,
    `${NPM_PACKAGE}-model`,
    `@${NPM_PACKAGE}`,
    CLI_BINARY_NAME,
    PYPI_PACKAGE,
    `${PYPI_PACKAGE}-model`,
    // the backup file uninstall leaves next to settings.json
    `${NPM_PACKAGE}-uninstall`,
  ]);
  for (const t of [script, yml])
    for (const n of names(t)) expect(known.has(n)).toBe(true);
  // and the ones that matter are really used
  expect(names(script).has(NPM_PACKAGE)).toBe(true);
  expect(names(script).has(`@${NPM_PACKAGE}`)).toBe(true);
  expect(names(script).has(`${PYPI_PACKAGE}-model`)).toBe(true);
  // the status line command, the config directory and the variable prefix
  expect(script).toContain(`"${CLI_BINARY_NAME} statusline"`);
  expect(script).toContain(`join(project, "${CONFIG_DIR}")`);
  expect(script).toContain(`join(fernHome, "${CONFIG_DIR}")`);
  expect(code(script)).toContain(`${ENV_PREFIX}HOME`);
  expect(code(script)).toContain(`${ENV_PREFIX}E2E_KEEP`);
  expect(code(script)).toContain(`["${CLI_BINARY_NAME}", "${CLI_NAME}"]`);
  expect(script).toContain(`/^${ENV_PREFIX}|`);
  expect(script).toContain(`@${NPM_PACKAGE}/${D}{t[k]}`);
  // the platform packages: the script's table is the packer's target list
  const keys = (block: string | undefined, re: RegExp) =>
    [...(block ?? "").matchAll(re)].map((m) => m[1]).sort();
  const packTargets = keys(
    /const TARGETS[^{]*\{([\s\S]*?)\n\};/.exec(pack)?.[1],
    /^ {2}"([a-z0-9-]+)":/gm,
  );
  const scriptTargets = keys(
    /const t: Record<string, string> = \{([\s\S]*?)\};/.exec(script)?.[1],
    /: "([a-z0-9-]+)"/g,
  );
  expect(packTargets.length).toBe(4);
  expect(scriptTargets).toEqual(packTargets);
});

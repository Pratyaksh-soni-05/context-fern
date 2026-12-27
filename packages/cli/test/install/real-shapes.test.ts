// Two things the rest of the install tests only imitate: the list that
// `claude plugin list --json` really prints (the fixture is copied from real
// output, other plugins reduced to their keys, paths and dates replaced), and
// the PATH block the real writer puts in a shell startup file.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addToShellRc,
  persistedPathHas,
  RC_BEGIN,
} from "../../src/install/path-setup";
import {
  MARKETPLACE_NAME,
  PLUGIN_NAME,
  pluginInstalled,
} from "../../src/install/plugin-setup";
import { removeShellRcBlock } from "../../src/install/uninstall-path";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fern-real-shapes-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const realList = () =>
  readFile(
    join(import.meta.dir, "fixtures", "plugin-list-real-shape.json"),
    "utf-8",
  );

test("pluginInstalled reads the list claude really prints: found by id, and not found when that entry is missing", async () => {
  const listed = await realList();
  expect(
    await pluginInstalled("claude", async () => ({ ok: true, output: listed })),
  ).toBe(true);

  const without = JSON.stringify(
    (JSON.parse(listed) as { id: string }[]).filter(
      (p) => p.id !== `${PLUGIN_NAME}@${MARKETPLACE_NAME}`,
    ),
  );
  expect(
    await pluginInstalled("claude", async () => ({
      ok: true,
      output: without,
    })),
  ).toBe(false);
});

test("the PATH block the real writer writes names the directory, persistedPathHas finds it, and it is gone once the block is removed", async () => {
  const rc = join(dir, ".zshrc");
  const bin = join(dir, "prefix", "bin");
  await writeFile(rc, "export A=1\n");

  const edit = await addToShellRc(rc, bin);
  if (edit === "already") throw new Error("expected a fresh edit");

  expect(await readFile(rc, "utf-8")).toContain(`export PATH='${bin}':"$PATH"`);
  expect(await persistedPathHas(bin, edit)).toBe(true);
  expect(await persistedPathHas(join(dir, "elsewhere", "bin"), edit)).toBe(
    false,
  );

  const removed = await removeShellRcBlock(rc, bin);
  expect(removed.state).toBe("removed");
  expect(await readFile(rc, "utf-8")).not.toContain(RC_BEGIN);
  expect(await persistedPathHas(bin, edit)).toBe(false);
});

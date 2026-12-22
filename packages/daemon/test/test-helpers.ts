// Mirrors packages/store/test/test-helpers.ts's pattern (a small,
// deliberate duplication rather than reaching into another package's
// test directory) — every temp dir's own name contains a space, since
// the real project path does.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempDir {
  path: string;
  cleanup(): Promise<void>;
}

export async function withTempProjectDir(): Promise<TempDir> {
  const base = join(tmpdir(), `fern daemon test ${Date.now()}`);
  await mkdir(base, { recursive: true });
  const path = await mkdtemp(join(base, "run-"));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

/** "new frond?" suggestions are off by default; a test that is about them opts in the way a user does, in the project's own config. */
export async function enableNewFrondSuggestions(
  projectPath: string,
): Promise<void> {
  await mkdir(join(projectPath, ".fern"), { recursive: true });
  await writeFile(
    join(projectPath, ".fern", "config.toml"),
    "[suggestions]\nnew_frond = true\n",
    "utf-8",
  );
}

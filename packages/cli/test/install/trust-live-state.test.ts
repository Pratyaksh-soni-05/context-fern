// `init` and `uninstall` trust what is true now, not what the install manifest
// says was true once: the plugin is checked against `claude plugin list`, the
// PATH entry against the persisted PATH, and an uninstall that has to keep the
// manifest drops the records of what it removed. Every test runs against a
// temporary directory with injected runners and an injected PATH reader; none
// reads or writes the real %LOCALAPPDATA%, ~/.claude, shell startup files or
// the user PATH (test/guard-real-home.test.ts stays green with them).

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION } from "@context-fern/core";
import { pluginVersionSkew } from "../../src/commands/hook";
import { runGlobalInit } from "../../src/install/global-init";
import {
  type InstallManifest,
  readManifest,
  writeManifest,
} from "../../src/install/manifest";
import {
  persistedPathHas,
  RC_BEGIN,
  RC_END,
} from "../../src/install/path-setup";
import {
  type CommandRunner,
  MARKETPLACE_SOURCE,
} from "../../src/install/plugin-setup";
import { runUninstall } from "../../src/install/uninstall";
import {
  EXE,
  type Fixture,
  fixture,
  initDeps,
  installFake,
  uninstallDeps,
} from "./stub-helpers";

let root: string;
let f: Fixture;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "fern-live-state-test-"));
  f = fixture(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
}, 60_000);

const out = () => f.logs.join("\n");
const rcFile = () => join(f.home, ".zshrc");

/** A `claude` that records every call and answers `plugin list --json` and `marketplace list --json` as told. */
function recordingRunner(opts: {
  plugins?: string | "fail";
  failOn?: string[];
}) {
  const calls: string[][] = [];
  const runner: CommandRunner = async (_cmd, args) => {
    calls.push(args);
    const line = args.join(" ");
    if (line === "plugin list --json") {
      return opts.plugins === "fail"
        ? { ok: false, output: "claude: could not read plugins" }
        : { ok: true, output: opts.plugins ?? "[]" };
    }
    if (line === "plugin marketplace list --json") {
      return { ok: true, output: "[]" };
    }
    if ((opts.failOn ?? []).some((w) => args.includes(w))) {
      return { ok: false, output: "simulated failure" };
    }
    return { ok: true, output: "" };
  };
  return { runner, calls };
}

/** An install made by the real init code, then a manifest that records what an earlier full init would have. */
async function installWithRecords(records: Partial<InstallManifest>) {
  const layout = await installFake(f);
  const m = await readManifest(layout.manifestPath);
  if (m === null) throw new Error("no manifest after install");
  await writeManifest(layout.manifestPath, { ...m, ...records });
  return { layout, installed: join(layout.binDir, `context-fern${EXE}`) };
}

const LISTED = JSON.stringify([{ id: "fern@context-fern" }]);

const PLUGIN_RECORD = {
  method: "claude-cli",
  marketplace: "context-fern",
  plugin: "fern@context-fern",
  marketplaceAddedByInit: true,
} as const;

// ---- init: the plugin ----------------------------------------------------

test("manifest says the plugin is installed but `claude plugin list` is empty: init adds the marketplace, installs the plugin and says so", async () => {
  const { installed } = await installWithRecords({ plugin: PLUGIN_RECORD });
  const { runner, calls } = recordingRunner({ plugins: "[]" });
  f.logs.length = 0;

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(calls).toContainEqual(["plugin", "list", "--json"]);
  expect(calls).toContainEqual([
    "plugin",
    "marketplace",
    "add",
    MARKETPLACE_SOURCE,
  ]);
  expect(calls).toContainEqual(["plugin", "install", "fern@context-fern"]);
  expect(out()).toContain("installed the Claude Code plugin");
  expect(out()).not.toContain("the Claude Code plugin is already installed");
  expect((await readManifest(f.manifestPath))?.plugin?.method).toBe(
    "claude-cli",
  );
});

test("manifest says the plugin is installed and Claude Code lists it: init says so and runs nothing else", async () => {
  const { installed } = await installWithRecords({ plugin: PLUGIN_RECORD });
  const { runner, calls } = recordingRunner({
    plugins: JSON.stringify([
      { id: "fern@context-fern", version: CLI_VERSION },
    ]),
  });
  f.logs.length = 0;

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(out()).toContain("the Claude Code plugin is already installed");
  expect(calls).toEqual([["plugin", "list", "--json"]]);
});

test("`claude plugin list` fails: init does not take that for 'installed' and installs the plugin", async () => {
  const { installed } = await installWithRecords({ plugin: PLUGIN_RECORD });
  const { runner, calls } = recordingRunner({ plugins: "fail" });
  f.logs.length = 0;

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(calls).toContainEqual(["plugin", "install", "fern@context-fern"]);
  expect(out()).toContain("installed the Claude Code plugin");
  expect(out()).not.toContain("the Claude Code plugin is already installed");
});

test("`claude plugin list` prints something that is not a list: same as unreadable, the plugin is installed", async () => {
  const { installed } = await installWithRecords({ plugin: PLUGIN_RECORD });
  const { runner, calls } = recordingRunner({ plugins: "not json at all" });

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(calls).toContainEqual(["plugin", "install", "fern@context-fern"]);
});

// ---- init: the PATH entry ------------------------------------------------

const RC_RECORD = () =>
  ({
    kind: "shell-rc",
    file: rcFile(),
    beginMarker: RC_BEGIN,
    endMarker: RC_END,
  }) as const;

test("a recorded PATH edit that the persisted PATH no longer has is redone, the record is refreshed, and init says what it did", async () => {
  const { layout, installed } = await installWithRecords({
    pathEdit: RC_RECORD(),
  });
  f.logs.length = 0;
  const asked: string[] = [];

  await runGlobalInit(
    { "no-plugin": "true", "add-to-path": "true" },
    initDeps(f, installed, {
      hasPersistedPath: async (dir, edit) => {
        asked.push(`${edit.kind} ${dir}`);
        return false;
      },
    }),
  );

  expect(asked).toEqual([`shell-rc ${layout.binDir}`]);
  expect(out()).toContain("is no longer in the PATH block");
  expect(out()).toContain(`added ${layout.binDir} to PATH in ${rcFile()}`);
  expect(await readFile(rcFile(), "utf-8")).toContain(RC_BEGIN);
  const m = await readManifest(f.manifestPath);
  expect(m?.pathEdit?.kind).toBe("shell-rc");
});

test("a recorded PATH edit that the persisted PATH still has is left alone, and this terminal is told to be reopened", async () => {
  await installWithRecords({ pathEdit: RC_RECORD() });
  f.logs.length = 0;

  await runGlobalInit(
    { "no-plugin": "true", "add-to-path": "true" },
    initDeps(f, join(f.prefix, "bin", `context-fern${EXE}`), {
      hasPersistedPath: async () => true,
    }),
  );

  expect(existsSync(rcFile())).toBe(false); // nothing was written
  expect(out()).not.toContain("no longer in");
  expect(out()).not.toContain("added ");
  expect(out()).toContain("this terminal predates it · open a new terminal");
});

test("when the persisted PATH cannot be read, the recorded edit is trusted as before, init says so, and nothing is written", async () => {
  await installWithRecords({ pathEdit: RC_RECORD() });
  f.logs.length = 0;

  await runGlobalInit(
    { "no-plugin": "true", "add-to-path": "true" },
    initDeps(f, join(f.prefix, "bin", `context-fern${EXE}`), {
      hasPersistedPath: async () => undefined,
    }),
  );

  expect(out()).toContain(
    "could not read your persisted PATH, so the PATH edit an earlier init recorded is taken as still in place",
  );
  expect(out()).not.toContain("no longer in");
  expect(out()).not.toContain("added ");
  expect(existsSync(rcFile())).toBe(false);
  const m = await readManifest(f.manifestPath);
  expect(m?.pathEdit?.kind).toBe("shell-rc");
});

// The fixture's platform is "linux", whose PATH separator is ":" and cannot hold a Windows temp path ("C:\...").
const unixPaths = process.platform === "win32" ? test.skip : test;

unixPaths(
  "when the persisted PATH has the directory and this terminal's PATH has it too, there is nothing to say about reopening",
  async () => {
    const { layout, installed } = await installWithRecords({
      pathEdit: RC_RECORD(),
    });
    f.logs.length = 0;

    await runGlobalInit(
      { "no-plugin": "true" },
      initDeps(f, installed, {
        env: {
          FERN_INSTALL_PREFIX: f.prefix,
          PATH: layout.binDir,
          SHELL: "/bin/zsh",
        },
        hasPersistedPath: async () => true,
      }),
    );

    expect(out()).toContain("is on your PATH");
    expect(out()).not.toContain("predates");
  },
);

test("persistedPathHas reads the rc file's marked block, never this process's PATH", async () => {
  const edit = RC_RECORD();
  expect(await persistedPathHas("/x/bin", edit)).toBe(false); // no file
  await mkdir(f.home, { recursive: true });
  await writeFile(rcFile(), "export A=1\n");
  expect(await persistedPathHas("/x/bin", edit)).toBe(false);
  await writeFile(
    rcFile(),
    `export A=1\n${RC_BEGIN}\nexport PATH='/x/bin':"$PATH"\n${RC_END}\n`,
  );
  expect(await persistedPathHas("/x/bin", edit)).toBe(true);
  // A block that exists but names some other directory is not this edit.
  expect(await persistedPathHas("/y/bin", edit)).toBe(false);
});

// ---- uninstall: the manifest that has to be kept -------------------------

// A daemon that cannot be stopped makes the uninstall incomplete on any host:
// the binary stays, so the manifest is rewritten rather than removed.
const stuckDaemon = async () =>
  ({
    state: "unresponsive-left",
    pid: 4242,
    why: "it does not answer",
  }) as const;

async function settings(command: string) {
  const dir = join(f.home, ".claude");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "settings.json"),
    JSON.stringify({ statusLine: { type: "command", command } }),
  );
}

async function withRcBlock() {
  await mkdir(f.home, { recursive: true });
  await writeFile(
    rcFile(),
    `export A=1\n${RC_BEGIN}\nexport PATH='${join(f.prefix, "bin")}':"$PATH"\n${RC_END}\n`,
  );
}

test("an uninstall that keeps the manifest drops the plugin, PATH and statusline records it removed", async () => {
  await withRcBlock();
  await settings("context-fern statusline");
  const { layout } = await installWithRecords({
    plugin: PLUGIN_RECORD,
    pathEdit: RC_RECORD(),
    statusline: {
      file: join(f.home, ".claude", "settings.json"),
      command: "context-fern statusline",
      backupPath: null,
    },
  });
  const { runner } = recordingRunner({ plugins: LISTED });

  const report = await runUninstall(
    { yes: "true" },
    uninstallDeps(f, {
      which: () => "claude",
      runner,
      stopDaemon: stuckDaemon,
    }),
  );

  expect(report.exitCode).toBe(1); // the daemon is still there
  expect(report.removed).toContain("plugin fern@context-fern");
  expect(report.removed).toContain("marketplace context-fern");
  const kept = await readManifest(layout.manifestPath);
  expect(kept).not.toBeNull(); // still there: files are left
  expect(kept?.plugin).toBeNull();
  expect(kept?.pathEdit).toBeNull();
  expect(kept?.statusline).toBeUndefined();
  expect(kept?.files.length).toBeGreaterThan(0);
});

test("an uninstall that keeps the manifest keeps the record of each item whose removal failed or was left alone", async () => {
  await withRcBlock();
  // Not the command init recorded and not an old fern command: left alone.
  await settings("my-own-statusline --fancy");
  const { layout } = await installWithRecords({
    plugin: PLUGIN_RECORD,
    pathEdit: RC_RECORD(),
    statusline: {
      file: join(f.home, ".claude", "settings.json"),
      command: "context-fern statusline",
      backupPath: null,
    },
  });
  const { runner } = recordingRunner({
    plugins: LISTED,
    failOn: ["uninstall"],
  });

  const report = await runUninstall(
    { yes: "true", "keep-path": "true" },
    uninstallDeps(f, {
      which: () => "claude",
      runner,
      stopDaemon: stuckDaemon,
    }),
  );

  expect(report.failed.map((x) => x.what)).toContain(
    "plugin fern@context-fern",
  );
  const kept = await readManifest(layout.manifestPath);
  expect(kept?.plugin?.method).toBe("claude-cli"); // the plugin was not removed
  expect(kept?.pathEdit?.kind).toBe("shell-rc"); // --keep-path
  expect(kept?.statusline?.command).toBe("context-fern statusline"); // left alone
});

// ---- the version-skew receipt --------------------------------------------

test("the skew receipt uses the fern prefix, names both versions and says to restart Claude Code", async () => {
  const pluginRoot = join(root, "plugin-cache", "0.0.1-old");
  await mkdir(join(pluginRoot, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(pluginRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "fern", version: "0.0.1-old" }),
  );

  const receipt = await pluginVersionSkew(pluginRoot);

  expect(receipt).toBe(
    `fern ▸ this session is running plugin 0.0.1-old, the installed binary is ${CLI_VERSION} · restart Claude Code`,
  );
});

test("the skew receipt fires exactly when it did before: not for equal versions, a missing manifest or no plugin root", async () => {
  const pluginRoot = join(root, "plugin-cache", "same");
  await mkdir(join(pluginRoot, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(pluginRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({ version: CLI_VERSION }),
  );
  expect(await pluginVersionSkew(pluginRoot)).toBeNull();
  expect(await pluginVersionSkew(join(root, "nowhere"))).toBeNull();
  const saved = process.env.CLAUDE_PLUGIN_ROOT;
  delete process.env.CLAUDE_PLUGIN_ROOT;
  try {
    expect(await pluginVersionSkew()).toBeNull(); // not running inside the plugin
  } finally {
    if (saved !== undefined) process.env.CLAUDE_PLUGIN_ROOT = saved;
  }
});

// ---- review fixes: what a skipped or failed setup must not forget ---------

test("a declined plugin setup keeps the record of the earlier one, and an unreadable list is not called 'not installed'", async () => {
  const { layout, installed } = await installWithRecords({
    plugin: PLUGIN_RECORD,
  });
  const { runner, calls } = recordingRunner({ plugins: "fail" });
  f.logs.length = 0;

  await runGlobalInit(
    {}, // no --yes, not interactive: no consent
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(out()).toContain("could not read Claude Code's plugin list");
  expect(out()).not.toContain("is not installed in Claude Code");
  expect(calls).toEqual([["plugin", "list", "--json"]]);
  expect((await readManifest(layout.manifestPath))?.plugin).toEqual(
    PLUGIN_RECORD,
  );
});

test("a plugin setup that cannot run (no claude command) keeps the earlier claude-cli record", async () => {
  const { layout, installed } = await installWithRecords({
    plugin: PLUGIN_RECORD,
  });

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => null }),
  );

  expect((await readManifest(layout.manifestPath))?.plugin).toEqual(
    PLUGIN_RECORD,
  );
});

test("installing the plugin again keeps the claim that init added the marketplace, so uninstall still removes it", async () => {
  const { layout, installed } = await installWithRecords({
    plugin: PLUGIN_RECORD,
  });
  // The marketplace is still configured (init added it last time) but the plugin is gone.
  const calls: string[][] = [];
  const runner: CommandRunner = async (_c, args) => {
    calls.push(args);
    const line = args.join(" ");
    if (line === "plugin list --json") return { ok: true, output: "[]" };
    if (line === "plugin marketplace list --json")
      return { ok: true, output: JSON.stringify([{ name: "context-fern" }]) };
    return { ok: true, output: "" };
  };

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => "claude", runner }),
  );

  expect(calls).toContainEqual(["plugin", "install", "fern@context-fern"]);
  expect(
    (await readManifest(layout.manifestPath))?.plugin?.marketplaceAddedByInit,
  ).toBe(true);
});

test("uninstall treats a plugin that is already gone as settled and drops its record", async () => {
  const { layout } = await installWithRecords({ plugin: PLUGIN_RECORD });
  const { runner, calls } = recordingRunner({ plugins: "[]" });

  const report = await runUninstall(
    { yes: "true" },
    uninstallDeps(f, {
      which: () => "claude",
      runner,
      stopDaemon: stuckDaemon,
    }),
  );

  expect(report.failed).toEqual([]);
  expect(calls).not.toContainEqual([
    "plugin",
    "uninstall",
    "--",
    "fern@context-fern",
  ]);
  expect((await readManifest(layout.manifestPath))?.plugin).toBeNull();
});

test("a failed setup on top of an earlier manual record keeps the claim that init added the marketplace", async () => {
  const manual = {
    method: "manual",
    marketplace: "context-fern",
    marketplaceAddedByInit: true,
  } as const;
  const { layout, installed } = await installWithRecords({ plugin: manual });

  await runGlobalInit(
    { yes: "true" },
    initDeps(f, installed, { which: () => null }), // no claude: setup cannot run
  );

  const kept = (await readManifest(layout.manifestPath))?.plugin;
  expect(kept?.marketplaceAddedByInit).toBe(true);
  expect(kept?.marketplace).toBe("context-fern");
});

test("uninstall does not call a plugin gone when the list names it under another id than the manifest's", async () => {
  const { runner, calls } = recordingRunner({
    plugins: JSON.stringify([{ id: "fern@somewhere-else" }]),
  });
  await installWithRecords({
    plugin: { ...PLUGIN_RECORD, plugin: "fern@somewhere-else" },
  });

  await runUninstall(
    { yes: "true" },
    uninstallDeps(f, {
      which: () => "claude",
      runner,
      stopDaemon: stuckDaemon,
    }),
  );

  expect(calls).toContainEqual([
    "plugin",
    "uninstall",
    "--",
    "fern@somewhere-else",
  ]);
});

test("uninstall does not call a plugin gone when the list has entries it cannot read", async () => {
  const { runner, calls } = recordingRunner({
    plugins: JSON.stringify([{ name: "no id field" }]),
  });
  await installWithRecords({ plugin: PLUGIN_RECORD });

  await runUninstall(
    { yes: "true" },
    uninstallDeps(f, {
      which: () => "claude",
      runner,
      stopDaemon: stuckDaemon,
    }),
  );

  expect(calls).toContainEqual([
    "plugin",
    "uninstall",
    "--",
    "fern@context-fern",
  ]);
});

test("a Windows PATH removal that fails (PowerShell failed or timed out) keeps the pathEdit record and reports the failure", async () => {
  const edit = {
    kind: "windows-user-path",
    added: String.raw`C:\fern-test\bin`,
    valueKind: "ExpandString",
  } as const;
  const { layout } = await installWithRecords({ pathEdit: edit });

  const report = await runUninstall(
    { yes: "true" },
    uninstallDeps(f, {
      stopDaemon: stuckDaemon, // the manifest is rewritten, not removed
      removeWindowsPath: async () => {
        throw new Error("powershell.exe timed out");
      },
    }),
  );

  expect(report.failed.map((x) => x.what)).toContain("PATH entry");
  expect((await readManifest(layout.manifestPath))?.pathEdit).toEqual(edit);
});

test("a Windows PATH removal that finds the entry already gone drops the record, and one that removes it does too", async () => {
  for (const outcome of ["absent", "removed"] as const) {
    const edit = {
      kind: "windows-user-path",
      added: String.raw`C:\fern-test\bin`,
      valueKind: "ExpandString",
    } as const;
    const { layout } = await installWithRecords({ pathEdit: edit });

    await runUninstall(
      { yes: "true" },
      uninstallDeps(f, {
        stopDaemon: stuckDaemon,
        removeWindowsPath: async () => outcome,
      }),
    );

    expect((await readManifest(layout.manifestPath))?.pathEdit).toBeNull();
  }
});

test("with no claude command, init says claude is not on PATH, not that its list could not be read", async () => {
  const { installed } = await installWithRecords({ plugin: PLUGIN_RECORD });
  f.logs.length = 0;

  await runGlobalInit({}, initDeps(f, installed, { which: () => null }));

  expect(out()).toContain("the claude command is not on PATH");
  expect(out()).not.toContain("could not read Claude Code's plugin list");
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEmbedder } from "@context-fern/embed";
import { ensureDaemonRunning, stopRunningDaemon } from "../src/client";
import { daemonInfoPath } from "../src/daemon-info";
import { acquireDaemonLock, daemonLockPath } from "../src/daemon-lock";
import { closeAllProjects } from "../src/project-registry";
import { startDaemon } from "../src/server";

let home: string;
let originalFernHome: string | undefined;
const rec = (pid: number) => JSON.stringify({ pid, nonce: "n" });
const live = (pids: number[]) => async (pid: number) => pids.includes(pid);
const daemonLine = "bun run /x/serve-entrypoint.ts";
const inspectorFor = (line: string | null) => ({
  commandLine: async () => line,
  holdsPort: async () => false,
});

beforeEach(async () => {
  originalFernHome = process.env.FERN_HOME;
  home = await mkdtemp(join(tmpdir(), "fern-lockc-"));
  process.env.FERN_HOME = home;
  await mkdir(join(home, ".fern"), { recursive: true });
  await closeAllProjects();
});

afterEach(async () => {
  if (originalFernHome === undefined) delete process.env.FERN_HOME;
  else process.env.FERN_HOME = originalFernHome;
  await rm(home, { recursive: true, force: true });
});

test("a holder silent past the startup deadline is hung and is taken over; one that wrote daemon.json is not", async () => {
  await writeFile(daemonLockPath(home), rec(909));
  // let the file become older than the deadline: a file's mtime can read a
  // fraction of a millisecond later than Date.now(), which made an age of 0 ms flaky
  await new Promise((r) => setTimeout(r, 25));
  const hung = await acquireDaemonLock({
    homeDir: home,
    pid: 910,
    isLiveDaemon: live([909]),
    startupDeadlineMs: 0,
  });
  expect(hung.state).toBe("acquired");
  // 910 now holds it and has written its record: past the deadline it still counts
  await writeFile(
    daemonInfoPath(home),
    JSON.stringify({
      pid: 910,
      port: 1,
      token: "t",
      startedAt: "x",
      buildId: "b",
    }),
  );
  const again = await acquireDaemonLock({
    homeDir: home,
    pid: 911,
    isLiveDaemon: live([910]),
    startupDeadlineMs: 0,
  });
  expect(again).toEqual({ state: "held", pid: 910 });
});

test("daemon stop stops a daemon that holds the lock but has not written daemon.json yet", async () => {
  const child = spawn("bun", ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    await writeFile(daemonLockPath(home), rec(child.pid as number));
    const r = await stopRunningDaemon(10_000, {
      inspector: inspectorFor(daemonLine),
    });
    expect(r.state).toBe("stopped");
    await new Promise((res) => setTimeout(res, 300));
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(existsSync(daemonLockPath(home))).toBe(false);
  } finally {
    child.kill();
  }
});

test("daemon stop leaves a lock alone when its holder is not a daemon of ours", async () => {
  await writeFile(daemonLockPath(home), rec(process.pid));
  const r = await stopRunningDaemon(1000, {
    inspector: inspectorFor("/bin/vim notes.txt"),
  });
  expect(r.state).toBe("not-running");
  expect(existsSync(daemonLockPath(home))).toBe(true);
});

test("ensureDaemonRunning starts no second daemon while a live holder is still starting, and returns the one that appears", async () => {
  await writeFile(daemonLockPath(home), rec(process.pid));
  let spawned = 0;
  const starting = (async () => {
    await new Promise((r) => setTimeout(r, 400));
    // the holder finishes starting and writes daemon.json (the real startDaemon, taking over our placeholder lock)
    return startDaemon({
      embedder: new FakeEmbedder(),
      firstPort: 0,
      lock: { isLiveDaemon: async () => false },
    });
  })();
  const info = await ensureDaemonRunning({
    lock: { isLiveDaemon: live([process.pid]) },
    spawn: () => {
      spawned++;
    },
  });
  expect(spawned).toBe(0);
  const handle = await starting;
  expect(info.port).toBe(handle.port);
  await handle.stop();
});

test("ensureDaemonRunning starts one when nothing holds the lock", async () => {
  let spawned = 0;
  await expect(
    ensureDaemonRunning({
      lock: { isLiveDaemon: live([]) },
      spawn: () => {
        spawned++;
      },
    }),
  ).rejects.toThrow(/Timed out/);
  expect(spawned).toBe(1);
}, 20_000);

import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEmbedder } from "@context-fern/embed";
import { daemonInfoPath, readDaemonInfo } from "../src/daemon-info";
import {
  acquireDaemonLock,
  daemonLockPath,
  liveLockHolder,
  releaseDaemonLock,
} from "../src/daemon-lock";
import { closeAllProjects } from "../src/project-registry";
import { DaemonAlreadyRunning, startDaemon } from "../src/server";

let home: string;
let originalFernHome: string | undefined;
const DEAD_PID = 2_000_000_000; // above any real pid
const rec = (pid: number, nonce = "n") => JSON.stringify({ pid, nonce });

beforeEach(async () => {
  originalFernHome = process.env.FERN_HOME;
  home = await mkdtemp(join(tmpdir(), "fern-lock-"));
  process.env.FERN_HOME = home;
  await mkdir(join(home, ".fern"), { recursive: true });
  await closeAllProjects();
});

afterEach(async () => {
  if (originalFernHome === undefined) delete process.env.FERN_HOME;
  else process.env.FERN_HOME = originalFernHome;
  await rm(home, { recursive: true, force: true });
});

// every pid below "is a daemon" except the dead one
const live = (pids: number[]) => async (pid: number) => pids.includes(pid);

test("two daemons starting at once: exactly one runs, the other stands down, and daemon.json names the one that runs", async () => {
  const lock = { isLiveDaemon: live([process.pid]) };
  const results = await Promise.allSettled([
    startDaemon({ embedder: new FakeEmbedder(), firstPort: 0, lock }),
    startDaemon({ embedder: new FakeEmbedder(), firstPort: 0, lock }),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  expect(ok.length).toBe(1);
  expect(lost.length).toBe(1);
  expect((lost[0] as PromiseRejectedResult).reason).toBeInstanceOf(
    DaemonAlreadyRunning,
  );
  const handle = (
    ok[0] as PromiseFulfilledResult<{ port: number; stop(): Promise<void> }>
  ).value;
  expect((await readDaemonInfo(home))?.port).toBe(handle.port);
  await handle.stop();
});

test("a stale lock whose holder is gone is taken over", async () => {
  await writeFile(daemonLockPath(home), rec(DEAD_PID));
  const h = await startDaemon({
    embedder: new FakeEmbedder(),
    firstPort: 0,
    lock: { isLiveDaemon: live([]) },
  });
  const now = JSON.parse(await readFile(daemonLockPath(home), "utf-8"));
  expect(now.pid).toBe(process.pid);
  await h.stop();
});

test("after stop() there is neither a lock nor a daemon.json", async () => {
  const h = await startDaemon({ embedder: new FakeEmbedder(), firstPort: 0 });
  expect(existsSync(daemonLockPath(home))).toBe(true);
  expect(existsSync(daemonInfoPath(home))).toBe(true);
  await h.stop();
  expect(existsSync(daemonLockPath(home))).toBe(false);
  expect(existsSync(daemonInfoPath(home))).toBe(false);
});

test("a lock held by a live program that is not our daemon does not block a start", async () => {
  await writeFile(daemonLockPath(home), rec(4242));
  const h = await startDaemon({
    embedder: new FakeEmbedder(),
    firstPort: 0,
    lock: { isLiveDaemon: async () => false },
  });
  expect((await readDaemonInfo(home))?.port).toBe(h.port);
  await h.stop();
});

test("eight concurrent takeovers of one stale lock: exactly one wins, the rest see a live holder", async () => {
  await writeFile(daemonLockPath(home), rec(DEAD_PID));
  const pids = [101, 102, 103, 104, 105, 106, 107, 108];
  const out = await Promise.all(
    pids.map((pid) =>
      acquireDaemonLock({ homeDir: home, pid, isLiveDaemon: live(pids) }),
    ),
  );
  const won = out.filter((r) => r.state === "acquired");
  expect(won.length).toBe(1);
  expect(out.filter((r) => r.state === "held").length).toBe(7);
  const winner = pids[out.findIndex((r) => r.state === "acquired")];
  expect(JSON.parse(await readFile(daemonLockPath(home), "utf-8")).pid).toBe(
    winner as number,
  );
  // no half-moved files left behind
  expect(
    readdirSync(join(home, ".fern")).filter(
      (f) => f.includes("stale") || f.includes("takeover"),
    ),
  ).toEqual([]);
});

test("a lock that cannot be used never blocks startup: it starts without one", async () => {
  // a directory where the lock file should be: creating it fails with EEXIST,
  // reading it fails with EISDIR, which is not EEXIST
  await mkdir(daemonLockPath(home), { recursive: true });
  const r = await acquireDaemonLock({ homeDir: home, isLiveDaemon: live([]) });
  expect(r.state).toBe("unlocked");
  const h = await startDaemon({ embedder: new FakeEmbedder(), firstPort: 0 });
  expect((await readDaemonInfo(home))?.port).toBe(h.port);
  await h.stop();
  // and a home that is not a directory at all
  const blocked = join(home, "afile");
  await writeFile(blocked, "x");
  const r2 = await acquireDaemonLock({ homeDir: blocked });
  expect(r2.state).toBe("unlocked");
});

test("a daemon that stands down removes nothing: not the holder's lock, not its daemon.json", async () => {
  await writeFile(daemonLockPath(home), rec(555, "mine"));
  await writeFile(
    daemonInfoPath(home),
    JSON.stringify({
      pid: 555,
      port: 1,
      token: "t",
      startedAt: "x",
      buildId: "b",
    }),
  );
  await expect(
    startDaemon({
      embedder: new FakeEmbedder(),
      firstPort: 0,
      lock: { isLiveDaemon: live([555]) },
    }),
  ).rejects.toBeInstanceOf(DaemonAlreadyRunning);
  expect(await readFile(daemonLockPath(home), "utf-8")).toBe(rec(555, "mine"));
  expect((await readDaemonInfo(home))?.pid).toBe(555);
});

test("only the owner's pid removes the lock", async () => {
  await writeFile(daemonLockPath(home), rec(777));
  await releaseDaemonLock(778, home);
  expect(existsSync(daemonLockPath(home))).toBe(true);
  await releaseDaemonLock(777, home);
  expect(existsSync(daemonLockPath(home))).toBe(false);
  await releaseDaemonLock(777, home); // already gone: no error
});

test("an empty lock file is a holder still writing it; an old one is stale", async () => {
  await writeFile(daemonLockPath(home), "");
  const young = await acquireDaemonLock({
    homeDir: home,
    isLiveDaemon: live([]),
  });
  expect(young).toEqual({ state: "held", pid: 0 });
  // let the file become older than the grace: a file's mtime can read a fraction
  // of a millisecond later than Date.now(), which made an age of 0 ms flaky
  await new Promise((r) => setTimeout(r, 25));
  const old = await acquireDaemonLock({
    homeDir: home,
    isLiveDaemon: live([]),
    writingGraceMs: 0,
  });
  expect(old.state).toBe("acquired");
});

test("liveLockHolder names a live holder and ignores a stale one", async () => {
  await writeFile(daemonLockPath(home), rec(31337));
  expect(
    await liveLockHolder({ homeDir: home, isLiveDaemon: live([31337]) }),
  ).toBe(31337);
  expect(
    await liveLockHolder({ homeDir: home, isLiveDaemon: live([]) }),
  ).toBeNull();
});

// Real processes: several daemons started at the same moment.
async function raceRealDaemons(count: number): Promise<void> {
  const entry = join(import.meta.dir, "../src/serve-entrypoint.ts");
  const env = { ...process.env, FERN_HOME: home };
  const kids = Array.from({ length: count }, () =>
    spawn("bun", ["run", entry], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }),
  );
  const output: string[] = [];
  kids.forEach((k, i) => {
    const note = (d: unknown) =>
      output.push(`#${i + 1} pid ${k.pid}: ${String(d).trim()}`);
    k.stdout?.on("data", note);
    k.stderr?.on("data", note);
  });
  const exited = kids.map(
    (k) => new Promise<number | null>((r) => k.once("exit", (c) => r(c))),
  );
  try {
    // the losers exit on their own; wait until all but one have
    const deadline = Date.now() + 90_000;
    while (
      kids.filter((k) => k.exitCode === null && k.signalCode === null).length >
        1 ||
      !existsSync(daemonInfoPath(home))
    ) {
      if (Date.now() > deadline)
        throw new Error(
          `daemons did not settle in 90 s; exit codes ${kids.map((k) => k.exitCode)}; daemon.json ${existsSync(daemonInfoPath(home))}; lock ${existsSync(daemonLockPath(home)) ? await readFile(daemonLockPath(home), "utf-8") : "none"} | ${output.join(" | ")}`,
        );
      await new Promise((r) => setTimeout(r, 200));
    }
    const alive = kids.filter(
      (k) => k.exitCode === null && k.signalCode === null,
    );
    expect(alive.length).toBe(1);
    const codes = await Promise.all(
      kids.map((k, i) =>
        k === alive[0] ? Promise.resolve("running") : exited[i],
      ),
    );
    expect(codes.filter((c) => c === 0).length).toBe(count - 1);
    expect((await readDaemonInfo(home))?.pid).toBe(alive[0]?.pid as number);
    expect(JSON.parse(await readFile(daemonLockPath(home), "utf-8")).pid).toBe(
      alive[0]?.pid as number,
    );
  } finally {
    for (const k of kids) k.kill();
    await Promise.all(exited);
  }
}

test("four real daemon processes started at once: one stays alive, three exit 0, daemon.json names the live one", async () => {
  await raceRealDaemons(4);
}, 120_000);

test("the same race against a stale lock left by a crashed daemon", async () => {
  await writeFile(daemonLockPath(home), rec(DEAD_PID));
  await raceRealDaemons(4);
}, 120_000);

// ~/.fern/daemon.lock — one daemon per machine. Before this, nothing stopped
// two daemons starting at once (a SessionStart hook and `new` both found no
// daemon.json and both spawned one): each walked to the next free port, the
// last writer of daemon.json won, and the other ran on with no record, so
// `daemon stop` never found it. A daemon now takes this lock before it loads
// the embedder; a second one finds a live holder and exits quietly.
//
// Rules, in order of importance:
//  - It never blocks startup. Any failure other than "the lock already
//    exists" (a read-only home, no permission) is reported and the daemon
//    starts without a lock.
//  - A stale lock (its holder is gone, is not a daemon of ours, or has been
//    starting for longer than STARTUP_DEADLINE_MS without ever writing
//    daemon.json) is taken over atomically: one process at a time holds a
//    takeover guard (`daemon.lock.takeover`, created with `wx`); under it the
//    lock is checked to still be the stale text, renamed aside to a name no
//    one else uses, and created again with `wx`. Everyone else stands down.
//  - Only the owner's pid removes the lock.
// Only node:fs and the process inspector are used, so the client may import it.

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { daemonInfoDir, readDaemonInfo } from "./daemon-info";
import {
  defaultInspector,
  isDaemonCommandLine,
  type ProcessInspector,
} from "./process-inspect";

export interface LockRecord {
  pid: number;
  /** Tells two locks held by the same pid apart, and a lock we judged stale from a fresh one that replaced it. */
  nonce: string;
}

export type LockResult =
  /** This process holds the lock and must release it. */
  | { state: "acquired"; record: LockRecord }
  /** A live daemon of ours holds it: exit quietly. `pid` is 0 while the holder is still writing its record. */
  | { state: "held"; pid: number }
  /** The lock could not be used (`why`); start without one. */
  | { state: "unlocked"; why: string };

export interface LockOptions {
  /** Home directory override, as in daemon-info.ts. */
  homeDir?: string;
  pid?: number;
  /** Whether `pid` is a running daemon of ours. Replaceable in tests. Default: its command line is one of the two ways a daemon is started. */
  isLiveDaemon?: (pid: number) => Promise<boolean>;
  /** A record that is empty or unreadable is a holder still writing it for this long (ms), a stale file after. */
  writingGraceMs?: number;
  /** A holder that has not written daemon.json this long (ms) after taking the lock is hung, not starting. */
  startupDeadlineMs?: number;
}

/** The embedder loads in seconds; a holder silent for two minutes is stuck. */
export const STARTUP_DEADLINE_MS = 120_000;
/** A takeover guard older than this was left by a crashed process. */
const GUARD_STALE_MS = 10_000;

export function daemonLockPath(homeDir?: string): string {
  return join(daemonInfoDir(homeDir), "daemon.lock");
}

const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parse(text: string): LockRecord | null {
  try {
    const v = JSON.parse(text) as Partial<LockRecord>;
    if (Number.isSafeInteger(v.pid) && (v.pid as number) > 1 && v.nonce)
      return { pid: v.pid as number, nonce: String(v.nonce) };
  } catch {
    // unreadable: handled by the caller
  }
  return null;
}

/**
 * Whether the holder `rec` is a daemon that is up or still starting. A holder
 * that took the lock long ago and never wrote daemon.json is hung (stuck in
 * the embedder load): it does not count, so it cannot wedge every later start.
 */
async function holderCounts(
  rec: LockRecord,
  lockPath: string,
  options: LockOptions,
  isLive: (pid: number) => Promise<boolean>,
): Promise<boolean> {
  if (!(await isLive(rec.pid))) return false;
  const age = Date.now() - (await stat(lockPath)).mtimeMs;
  if (age < (options.startupDeadlineMs ?? STARTUP_DEADLINE_MS)) return true;
  return (await readDaemonInfo(options.homeDir))?.pid === rec.pid;
}

/** The pid a daemon of ours holds the lock with (up, or still starting), or null (no lock, a stale one, a hung one, or one that cannot be told). A lookup that fails reads as null here, so a client starts a daemon; acquireDaemonLock instead starts unlocked. */
export async function liveLockHolder(
  options: LockOptions = {},
): Promise<number | null> {
  const isLive = options.isLiveDaemon ?? defaultIsLiveDaemon();
  const lockPath = daemonLockPath(options.homeDir);
  try {
    const rec = parse(await readFile(lockPath, "utf-8"));
    return rec && (await holderCounts(rec, lockPath, options, isLive))
      ? rec.pid
      : null;
  } catch {
    return null;
  }
}

function defaultIsLiveDaemon(
  inspector: ProcessInspector = defaultInspector(),
): (pid: number) => Promise<boolean> {
  return async (pid) => {
    const line = await inspector.commandLine(pid); // throws Undetermined when it cannot tell
    return line !== null && isDaemonCommandLine(line);
  };
}

async function retryBusy<T>(op: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op();
    } catch (err) {
      if ((code(err) !== "EPERM" && code(err) !== "EBUSY") || i >= 5) throw err;
      await sleep(50);
    }
  }
}

async function createExclusive(path: string, text: string): Promise<boolean> {
  try {
    const fh = await open(path, "wx", 0o600);
    try {
      await fh.writeFile(text);
    } finally {
      await fh.close();
    }
    return true;
  } catch (err) {
    if (code(err) === "EEXIST") return false;
    throw err;
  }
}

export async function acquireDaemonLock(
  options: LockOptions = {},
): Promise<LockResult> {
  const pid = options.pid ?? process.pid;
  const lockPath = daemonLockPath(options.homeDir);
  const guardPath = `${lockPath}.takeover`;
  const isLive = options.isLiveDaemon ?? defaultIsLiveDaemon();
  const grace = options.writingGraceMs ?? 5000;
  const record: LockRecord = { pid, nonce: randomUUID() };
  const text = JSON.stringify(record);
  try {
    await mkdir(daemonInfoDir(options.homeDir), {
      recursive: true,
      mode: 0o700,
    });
    for (let attempt = 0; attempt < 6; attempt++) {
      if (await createExclusive(lockPath, text))
        return { state: "acquired", record };
      // Someone holds it, or left it behind.
      let seen: string;
      let ageMs: number;
      try {
        seen = await readFile(lockPath, "utf-8");
        ageMs = Date.now() - (await stat(lockPath)).mtimeMs;
      } catch (err) {
        if (code(err) === "ENOENT") continue; // released in between: try again
        throw err;
      }
      const holder = parse(seen);
      if (holder) {
        let counts: boolean;
        try {
          counts = await holderCounts(holder, lockPath, options, isLive);
        } catch (err) {
          if (code(err) === "ENOENT") continue; // released in between: try again
          throw err;
        }
        if (counts) return { state: "held", pid: holder.pid };
      } else if (ageMs < grace) {
        return { state: "held", pid: 0 }; // created but not yet written
      }
      // Stale. One takeover at a time.
      if (!(await createExclusive(guardPath, text))) {
        const guardAge = await stat(guardPath).then(
          (st) => Date.now() - st.mtimeMs,
          () => 0,
        );
        if (guardAge > GUARD_STALE_MS) await rm(guardPath, { force: true });
        else return { state: "held", pid: 0 }; // another takeover is under way
        continue;
      }
      try {
        // Under the guard the file can only change by a plain create, which
        // needs it absent, so if it is still the text we judged stale it still is.
        const now = await readFile(lockPath, "utf-8").catch(() => null);
        if (now === seen) {
          const aside = `${lockPath}.stale-${pid}-${randomUUID()}`;
          await retryBusy(() => rename(lockPath, aside));
          await rm(aside, { force: true }).catch(() => {});
        }
        if (await createExclusive(lockPath, text))
          return { state: "acquired", record };
      } finally {
        await rm(guardPath, { force: true }).catch(() => {});
      }
    }
    return { state: "unlocked", why: "the lock kept changing hands" };
  } catch (err) {
    return {
      state: "unlocked",
      why: `${code(err) ?? "error"}: ${(err as Error).message}`,
    };
  }
}

/** Removes the lock if `pid` owns it. A lock held by anyone else, or already gone, is left alone. Retries a Windows file that is briefly busy. */
export async function releaseDaemonLock(
  pid: number,
  homeDir?: string,
): Promise<void> {
  const lockPath = daemonLockPath(homeDir);
  for (let i = 0; i < 6; i++) {
    try {
      const rec = parse(await readFile(lockPath, "utf-8"));
      if (!rec || rec.pid !== pid) return;
      await rm(lockPath, { force: true });
      return;
    } catch (err) {
      if (code(err) === "ENOENT") return;
      if (code(err) !== "EPERM" && code(err) !== "EBUSY") return;
      await sleep(50);
    }
  }
}

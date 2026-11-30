// The only place startDaemon() runs automatically — `bun run` this file
// directly (the CLI spawns it detached). Importing @context-fern/daemon
// as a library (e.g. packages/cli's Stage 2 client code) must never
// start a server as a side effect.

import { CLI_NAME } from "@context-fern/core";
import { DaemonAlreadyRunning, startDaemon } from "./server";

if (import.meta.main) {
  try {
    const handle = await startDaemon();
    console.log(`${CLI_NAME} daemon listening on 127.0.0.1:${handle.port}`);
  } catch (err) {
    // Another daemon holds the lock: that is not a failure.
    if (!(err instanceof DaemonAlreadyRunning)) throw err;
    console.log(`${CLI_NAME} daemon: ${err.message}; exiting`);
    process.exit(0);
  }
}

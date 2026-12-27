// Loaded before every test run (bunfig.toml's [test].preload, after
// preload.ts). Fails the run if the tests changed the maintainer's real
// install manifest, the file `fern uninstall` trusts to know what init added
// (docs/decisions.md, 2026-12-27; post-launch item 40: a test that recorded a
// statusline wrote a temp path into it).
//
// preload.ts works out where that file is before redirecting anything and
// stores the path in __FERN_TEST_REAL_MANIFEST__; this fingerprints it now and
// again after the last test (a bun:test afterAll, as in daemon-guard.ts).
// There is no opt-out: if this fails, find the test that reaches the real
// layout and make it use FERN_INSTALL_PREFIX or an injected layout.

import { afterAll } from "bun:test";
import { fingerprint } from "./support/file-fingerprint";

const path = process.env.__FERN_TEST_REAL_MANIFEST__;
const before = path ? fingerprint(path) : undefined;

afterAll(() => {
  if (!path || before === undefined) return;
  const after = fingerprint(path);
  if (after === before) return;
  throw new Error(
    `the tests changed the real install manifest (${path}): sha-256 ${before} before the run, ${after} after. A test reached the real install layout; point it at FERN_INSTALL_PREFIX or an injected layout.`,
  );
});

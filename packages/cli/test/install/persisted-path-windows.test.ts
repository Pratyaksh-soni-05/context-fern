// windowsUserPathHas reads the persisted user PATH from the registry, read-only.
// Every test here points it at a scratch key (HKCU\Software\ContextFernTest-<random>),
// deleted afterwards; none touches HKCU\Environment, the real user PATH.
// Windows only.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { windowsUserPathHas } from "../../src/install/path-setup";

const win = process.platform === "win32" ? test : test.skip;

let sub: string;
beforeEach(() => {
  sub = `Software\\ContextFernTest-${randomBytes(6).toString("hex")}`;
});
afterEach(() => {
  try {
    execFileSync("reg.exe", ["delete", `HKCU\\${sub}`, "/f"], {
      stdio: "ignore",
    });
  } catch {
    // never created
  }
});

function regAdd(
  type: "REG_SZ" | "REG_EXPAND_SZ",
  value: string,
  name = "Path",
): void {
  // execFile, no shell: "%LOCALAPPDATA%" is stored as written, not expanded.
  execFileSync("reg.exe", [
    "add",
    `HKCU\\${sub}`,
    "/v",
    name,
    "/t",
    type,
    "/d",
    value,
    "/f",
  ]);
}

const DIR = "C:\\fern-persisted-test\\bin";
const has = (dir = DIR) => windowsUserPathHas(dir, { registrySubKey: sub });

win("a REG_SZ value that lists the directory has it", async () => {
  regAdd("REG_SZ", `C:\\other;${DIR}`);
  expect(await has()).toBe(true);
});

win("a REG_EXPAND_SZ value that lists the directory has it", async () => {
  regAdd("REG_EXPAND_SZ", `C:\\other;${DIR}`);
  expect(await has()).toBe(true);
});

win(
  "an entry written with %LOCALAPPDATA% matches the expanded directory",
  async () => {
    const local = process.env.LOCALAPPDATA;
    if (!local) return;
    regAdd(
      "REG_EXPAND_SZ",
      "C:\\other;%LOCALAPPDATA%\\fern-persisted-test\\bin",
    );
    expect(await has(`${local}\\fern-persisted-test\\bin`)).toBe(true);
  },
);

win("a trailing backslash on either side does not matter", async () => {
  regAdd("REG_SZ", `C:\\other;${DIR}\\`);
  expect(await has(DIR)).toBe(true);
  expect(await has(`${DIR}\\`)).toBe(true);
  regAdd("REG_SZ", `C:\\other;${DIR}`);
  expect(await has(`${DIR}\\`)).toBe(true);
});

win("casing does not matter", async () => {
  regAdd("REG_SZ", DIR.toUpperCase());
  expect(await has(DIR.toLowerCase())).toBe(true);
});

win(
  "a directory that is not listed is absent, even as a prefix of another",
  async () => {
    regAdd("REG_SZ", `C:\\other;${DIR}-more`);
    expect(await has()).toBe(false);
  },
);

win("a missing key is absent", async () => {
  expect(await has()).toBe(false);
});

win("a missing value in an existing key is absent", async () => {
  regAdd("REG_SZ", DIR, "NotPath");
  expect(await has()).toBe(false);
});

win("a PowerShell that cannot start is 'cannot tell', not absent", async () => {
  regAdd("REG_SZ", DIR);
  expect(
    await windowsUserPathHas(DIR, {
      registrySubKey: sub,
      powershell: "C:\\no-such-dir\\powershell.exe",
    }),
  ).toBeUndefined();
});

win("a PowerShell that times out is 'cannot tell', not absent", async () => {
  regAdd("REG_SZ", DIR);
  expect(
    await windowsUserPathHas(DIR, { registrySubKey: sub, timeoutMs: 1 }),
  ).toBeUndefined();
});

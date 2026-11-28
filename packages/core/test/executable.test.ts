import { expect, test } from "bun:test";
import { isShippedExecutable } from "../src/executable";

test("the shipped executable is recognised whatever separator the path uses", () => {
  for (const p of [
    "/home/a/.local/bin/context-fern",
    "/home/a/.local/bin/fern",
    "C:/Users/a/AppData/Local/context-fern/bin/context-fern.exe",
    "C:\\Users\\a\\AppData\\Local\\context-fern\\bin\\context-fern.exe",
    "C:\\Users\\a\\AppData\\Local\\context-fern\\bin\\FERN.EXE",
    "\\\\server\\share\\bin\\fern.exe",
    "context-fern.exe",
  ])
    expect(isShippedExecutable(p)).toBe(true);
});

test("bun and other programs are not the shipped executable, on either kind of path", () => {
  for (const p of [
    "/usr/local/bin/bun",
    "C:/bun/bun.exe",
    "C:\\Users\\a\\.bun\\bin\\bun.exe",
    // a folder named after the product does not make its contents the product
    "C:\\Users\\a\\context-fern\\bin\\bun.exe",
    "C:\\Users\\a\\fern\\node.exe",
    "C:\\tools\\not-context-fern.exe",
  ])
    expect(isShippedExecutable(p)).toBe(false);
});

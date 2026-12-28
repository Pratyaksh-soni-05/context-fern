import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

/** SHA-256 of a file's bytes, or "absent" when there is no such file. */
export function fingerprint(path: string): string {
  if (!existsSync(path)) return "absent";
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// The shape of packages/daemon/src/ui-embedded.generated.ts, which
// scripts/embed-ui.ts writes (and .gitignore keeps out of git) before a compile.
// This declaration is what lets a source checkout typecheck without it.

/** Every file under packages/ui/dist, keyed by its path relative to dist (`index.html`, `assets/index-<hash>.js`), as base64. */
export const EMBEDDED_UI: Record<string, string>;

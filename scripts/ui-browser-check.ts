#!/usr/bin/env bun
// Drives the REAL COMPILED binary's UI in headless Chromium: starts the
// binary's own daemon on a temp FERN_HOME and project, mints the one-time
// code the way `fern ui` does, opens /ui#code=<code>, and fails on anything a
// user would hit: a console error, a failed or non-200 request, a missing
// CSP header, a font that does not load, an API call that is refused after
// the code exchange, or a view that does not render. Everything the project
// holds is synthetic.
//
// usage: bun run scripts/ui-browser-check.ts <compiled-binary> [--shots <dir>]

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { CLI_NAME, CONFIG_DIR, ENV_PREFIX } from "@context-fern/core";
import { chromium } from "@playwright/test";

const binaryArg = process.argv[2];
if (!binaryArg) {
  console.error(
    "usage: bun run scripts/ui-browser-check.ts <compiled-binary> [--shots <dir>]",
  );
  process.exit(2);
}
const binary = resolve(binaryArg);
const shotsFlag = process.argv.indexOf("--shots");
const shotsDir = resolve(
  shotsFlag >= 0 && process.argv[shotsFlag + 1]
    ? (process.argv[shotsFlag + 1] as string)
    : join(tmpdir(), "fern-ui-browser-check"),
);
mkdirSync(shotsDir, { recursive: true });

const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${what}`);
  if (!ok) problems.push(what);
};

const fernHome = mkdtempSync(join(tmpdir(), "fern-ui-browser-home-"));
const project = realpathSync(
  mkdtempSync(join(tmpdir(), "fern-ui-browser-project-")),
);
// `init` installs the binary under the install prefix, so a prefix left at its
// default would replace the installed copy on a developer's own machine. The
// prefix is always a temp dir, and the check refuses to run if it would
// resolve to (or inside) the machine's real install, unless CI is set.
const installPrefix = realpathSync(
  mkdtempSync(join(tmpdir(), "fern-ui-browser-install-")),
);
const realInstall = resolve(
  process.platform === "win32"
    ? join(
        process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
        "context-fern",
      )
    : join(homedir(), ".local"),
);
const inside = relative(realInstall, installPrefix);
if (!process.env.CI && (inside === "" || !inside.startsWith(".."))) {
  console.error(
    `refusing to run: the install prefix ${installPrefix} is inside the real install ${realInstall}`,
  );
  process.exit(2);
}
const env = {
  ...process.env,
  [`${ENV_PREFIX}HOME`]: fernHome,
  [`${ENV_PREFIX}INSTALL_PREFIX`]: installPrefix,
} as Record<string, string>;

function run(args: string[]) {
  const r = spawnSync(binary, args, {
    cwd: project,
    env,
    encoding: "utf-8",
    timeout: 90_000,
  });
  if (r.status !== 0) {
    console.error(
      `${args.join(" ")} failed (${r.status})\n${r.stdout}\n${r.stderr}`,
    );
    process.exit(1);
  }
  return r.stdout;
}

run(["init", "--no"]);
run(["new", "auth-refactor"]);

const info = JSON.parse(
  readFileSync(join(fernHome, CONFIG_DIR, "daemon.json"), "utf-8"),
) as {
  port: number;
  token: string;
};
const origin = `http://127.0.0.1:${info.port}`;
const tokenHeader = {
  [`x-${CLI_NAME}-token`]: info.token,
  "content-type": "application/json",
};
async function post(path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: tokenHeader,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok)
    throw new Error(`${path}: http ${res.status} ${await res.text()}`);
  return res.json() as Promise<Record<string, unknown>>;
}

// A few synthetic turns so the Fern and List views have something to draw.
for (const prompt of [
  "synthetic prompt one about widgets",
  "synthetic prompt two about widgets",
  "synthetic prompt three about gadgets",
]) {
  await post("/prompt", { projectPath: project, prompt });
  await post("/exchange-end", {
    projectPath: project,
    replyGist: "synthetic reply",
  });
}
await post("/projects/open", { path: project });
const { code } = (await post("/ui-code", {})) as { code: string };

const browser = await chromium.launch({ headless: true });
const page = await (
  await browser.newContext({ viewport: { width: 1440, height: 960 } })
).newPage();

const consoleErrors: string[] = [];
const failedRequests: string[] = [];
const badStatuses: string[] = [];
const seen: {
  url: string;
  status: number;
  type: string;
  csp: string | null;
}[] = [];
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});
page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
page.on("requestfailed", (r) =>
  failedRequests.push(`${r.url()} ${r.failure()?.errorText}`),
);
page.on("response", (r) => {
  const url = new URL(r.url());
  seen.push({
    url: url.pathname,
    status: r.status(),
    type: r.headers()["content-type"] ?? "",
    csp: r.headers()["content-security-policy"] ?? null,
  });
  if (r.status() >= 400)
    badStatuses.push(`${r.status()} ${r.request().method()} ${url.pathname}`);
});

try {
  await page.goto(`${origin}/ui#code=${code}`);
  await page.waitForLoadState("networkidle");

  const doc = seen.find((s) => s.url === "/ui");
  check(doc?.status === 200, "/ui is 200");
  check(
    (doc?.csp ?? "").includes("default-src 'self'") &&
      (doc?.csp ?? "").includes("script-src 'self'"),
    "/ui carries the content-security-policy header",
  );
  check((await page.title()) === "Context Fern", "page title is Context Fern");
  check(
    !(await page.content()).includes("hasn't been built yet"),
    "not the 'not built yet' placeholder",
  );

  const assets = seen.filter(
    (s) => s.url.startsWith("/ui/") && s.url !== "/ui/",
  );
  check(
    assets.some((a) => a.url.endsWith(".js") && a.status === 200),
    "the script loaded with 200",
  );
  check(
    assets.some((a) => a.url.endsWith(".css") && a.status === 200),
    "the stylesheet loaded with 200",
  );
  const fonts = assets.filter((a) => /\.woff2?$/.test(a.url));
  check(
    fonts.length > 0 &&
      fonts.every((f) => f.status === 200 && f.type.includes("font/")),
    `fonts loaded with 200 (${fonts.length})`,
  );
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((f) => f.status === "loaded").length;
  });
  check(loaded > 0, `the page is using its web fonts (${loaded} loaded)`);

  const session = seen.find((s) => s.url === "/session");
  check(
    session?.status === 204,
    "the #code= exchange (POST /session) succeeds (204)",
  );
  check(
    !page.url().includes("code="),
    "the code is stripped from the visible URL",
  );
  const api = seen.filter(
    (s) => !s.url.startsWith("/ui") && s.url !== "/session",
  );
  check(
    api.length > 0 && api.every((s) => s.status === 200),
    `API calls after the exchange all succeeded (${api.map((a) => a.url).join(", ")})`,
  );

  await page.locator(".start-recent-row__name").first().click();
  await page.getByRole("tab", { name: "Fern" }).waitFor({ timeout: 15_000 });
  await page
    .locator(".fern-view svg path")
    .first()
    .waitFor({ timeout: 15_000 });
  check(
    (await page.locator(".frond-legend__row").count()) >= 2,
    "Fern view renders the stem and a frond in the legend",
  );
  check(
    (await page.locator(".fern-view svg circle").count()) > 0,
    "Fern view draws leaflet dots",
  );
  await page.screenshot({
    path: join(shotsDir, "1-fern-view.png"),
    fullPage: true,
  });

  for (const name of ["Journal", "Terminal", "Settings"]) {
    const button = page.getByRole("button", {
      name: `${name} (not in this release)`,
    });
    check(
      (await button.count()) === 1 && (await button.isDisabled()),
      `${name} is shown disabled and says it is not in this release`,
    );
  }
  await page.locator(".icon-rail").screenshot({
    path: join(shotsDir, "icon-rail.png"),
  });
  await page.getByRole("button", { name: /Routing mode/ }).click();
  const isolate = page.getByRole("option", { name: /isolate mode/ });
  check(
    (await isolate.isDisabled()) &&
      ((await isolate.textContent()) ?? "").includes("planned"),
    "the isolate option is disabled and says planned",
  );
  await page.screenshot({
    path: join(shotsDir, "mode-pill-open.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: "List" }).click();
  await page.locator(".list-view__row").first().waitFor({ timeout: 15_000 });
  check(
    (await page.locator(".list-view__row").count()) >= 3,
    "List view shows the synthetic turns",
  );
  await page.screenshot({
    path: join(shotsDir, "2-list-view.png"),
    fullPage: true,
  });

  await page.locator(".list-view__row").first().click();
  const inspector = page.getByText(/tokens/).first();
  await inspector.waitFor({ timeout: 10_000 });
  check(
    await inspector.isVisible(),
    "the Inspector opens for the selected turn",
  );
  await page.screenshot({
    path: join(shotsDir, "3-inspector.png"),
    fullPage: true,
  });
  await page.waitForLoadState("networkidle");
} catch (err) {
  check(false, `the flow ran to the end: ${(err as Error).message}`);
  await page
    .screenshot({ path: join(shotsDir, "failure.png"), fullPage: true })
    .catch(() => {});
}

check(
  consoleErrors.length === 0,
  `no console errors${consoleErrors.length ? `: ${consoleErrors.join(" | ")}` : ""}`,
);
check(
  failedRequests.length === 0,
  `no failed network requests${failedRequests.length ? `: ${failedRequests.join(" | ")}` : ""}`,
);
check(
  badStatuses.length === 0,
  `no 4xx/5xx responses${badStatuses.length ? `: ${badStatuses.join(" | ")}` : ""}`,
);

await browser.close();
spawnSync(binary, ["daemon", "stop"], { cwd: project, env, timeout: 30_000 });

if (!existsSync(join(shotsDir, "1-fern-view.png")))
  problems.push("no screenshot written");
if (problems.length > 0) {
  console.error(`\nui-browser-check: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(
  `\nui-browser-check: all checks passed; screenshots in ${shotsDir}`,
);

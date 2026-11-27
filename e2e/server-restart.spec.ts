import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

/**
 * Lab 8, chaos: the server goes away under a match. This test runs its own server process (the build
 * is the one the webServer of playwright.config.ts made) so it can kill it.
 */
const PORT = 8097;
const BASE = `http://127.0.0.1:${PORT}`;
const LOGS = mkdtempSync(join(tmpdir(), "dogfight-e2e-restart-"));

async function startServer(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["server/src/main.ts"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      LOG_LEVEL: "warn",
      LOG_DIR: LOGS,
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/ready`)).ok) return child;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}

function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

async function joinRoom(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.locator(".lobby .name input").fill("Ann");
  await page.locator('.lobby li[data-id="classic-1-1"]').click();
  await page.locator(".lobby .join").click();
  await expect(page.locator(".chat .net")).toHaveText("open");
}

test.describe.configure({ mode: "serial" });

test("SIGTERM under a match: back in the lobby with a message, and the rooms come back with the new server", async ({
  page,
}) => {
  let server = await startServer();
  try {
    await joinRoom(page);
    const exited = exitOf(server);
    server.kill("SIGTERM");
    expect(await exited).toBe(0);
    await expect(page.locator(".lobby .notice")).toHaveText(/server is restarting/);
    // the lobby keeps polling; a new process (a deploy) and the list is back
    server = await startServer();
    await expect(page.locator(".lobby .rooms li")).toHaveCount(4, { timeout: 10_000 });
    await expect(page.locator(".lobby .notice")).toBeVisible(); // still says what happened
  } finally {
    server.kill("SIGKILL");
  }
});

test("SIGKILL (no goodbye): a few reconnects, then the lobby says the connection was lost", async ({
  page,
}) => {
  const server = await startServer();
  try {
    await joinRoom(page);
    const t0 = Date.now();
    server.kill("SIGKILL");
    await expect(page.locator(".lobby .notice")).toHaveText(/Lost the connection/, {
      timeout: 15_000,
    });
    const ms = Date.now() - t0;
    console.log(`back in the lobby ${ms} ms after SIGKILL`);
    test.info().annotations.push({ type: "lobby after SIGKILL", description: `${ms} ms` });
  } finally {
    server.kill("SIGKILL");
  }
});

/**
 * Lab 4 check: two browser windows join one room, see each other and chat. Also creates a room from
 * the lobby. Screenshots go to docs/lab-04/.
 *
 *   npm run build && npm start                      (in another terminal, from the repo root)
 *   npm i --no-save playwright && npx playwright install chromium
 *   node client/tools/two-windows.js [http://localhost:8080]
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = fileURLToPath(new URL("../../docs/lab-04/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1100, height: 680 } });
const errors = [];
const texts = (page, sel) => page.$$eval(sel, (els) => els.map((el) => el.textContent));

async function openLobby(name) {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  await page.goto(`${BASE}/?probe`);
  await page.waitForSelector('.lobby li[data-id="classic-1-1"]');
  await page.fill(".lobby .name input", name);
  return page;
}
async function join(page, roomId) {
  await page.click(`.lobby li[data-id="${roomId}"]`);
  await page.click(".lobby .join");
  await page.waitForFunction(() => window.__dogfight.probe.connection?.status === "open");
}
async function say(page, text) {
  await page.keyboard.press("Enter");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

// 1. the lobby: create a room through POST /api/rooms
const lobby = await openLobby("Taras");
await lobby.fill('.lobby .create input[name="room"]', "Friday Night");
await lobby.selectOption('.lobby .create select[name="arena"]', "belt");
await lobby.click(".lobby .create button");
await lobby.waitForSelector('.lobby li[data-id^="friday-night-"]');
await lobby.screenshot({ path: `${OUT}lobby.png` });
await lobby.close();

// 2. two windows, one room, chat
const a = await openLobby("Taras");
await join(a, "classic-1-1");
const b = await openLobby("Olena");
await join(b, "classic-1-1");
await a.waitForTimeout(300);
await say(a, "привіт, летимо?");
await b.waitForTimeout(300);
await say(b, "так, я в кімнаті");
await a.waitForTimeout(600);
await a.screenshot({ path: `${OUT}window-a.png` });
await b.screenshot({ path: `${OUT}window-b.png` });
console.log("A chat:  ", await texts(a, ".chat .messages li"));
console.log("B chat:  ", await texts(b, ".chat .messages li"));
console.log("B roster:", await texts(b, ".chat .roster li"));
await b.close();
await a.waitForTimeout(300);
console.log("A after B closed the tab:", (await texts(a, ".chat .messages li")).at(-1));
console.log("page errors:", errors);
await browser.close();

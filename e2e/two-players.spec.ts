import { type Browser, expect, type Page, test } from "@playwright/test";
import { z } from "zod";

/** Ships drawn in this page that belong to someone else: [x, y] (read through ?probe's window.__dogfight). */
const OTHERS = `(() => {
  const net = window.__dogfight && window.__dogfight.net;
  if (!net) return [];
  return [...net].filter((e) => e.kind === "ship" && e.playerId !== "p1").map((e) => [e.pos.x, e.pos.y]);
})()`;
const Positions = z.array(z.tuple([z.number(), z.number()]));

async function join(browser: Browser, name: string, room: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1100, height: 680 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/?probe");
  await page.locator(".lobby .name input").fill(name);
  await page.locator(`.lobby li[data-id="${room}"]`).click();
  await page.locator(".lobby .join").click();
  await expect(page.locator(".chat .net")).toHaveText("open");
  return page;
}

test("two players in one room: roster, movement, chat", async ({ browser }) => {
  const a = await join(browser, "Ann", "duel-4");
  const b = await join(browser, "Bo", "duel-4");

  // the roster reaches both windows
  await expect(a.locator(".chat .roster li")).toHaveCount(2);
  await expect(b.locator(".chat .roster li")).toHaveText(["Ann", "Bo (you)"]);

  // B sees A's ship
  await expect.poll(async () => Positions.parse(await b.evaluate(OTHERS)).length).toBe(1);
  const before = Positions.parse(await b.evaluate(OTHERS))[0] ?? [0, 0];

  // A flies; B observes the movement within 500 ms of the key press
  const pressed = Date.now();
  await a.keyboard.down("ArrowUp");
  await expect
    .poll(
      async () => {
        const [x, y] = Positions.parse(await b.evaluate(OTHERS))[0] ?? before;
        return Math.hypot(x - before[0], y - before[1]);
      },
      { intervals: [20], timeout: 2000 },
    )
    .toBeGreaterThan(2);
  const seenAfter = Date.now() - pressed;
  await a.keyboard.up("ArrowUp");
  expect(seenAfter).toBeLessThan(500);
  test.info().annotations.push({ type: "movement seen after", description: `${seenAfter} ms` });
  console.log(`B saw A move ${seenAfter} ms after the key press`);

  // chat
  await a.keyboard.press("Enter");
  await a.keyboard.type("hello from Ann");
  await a.keyboard.press("Enter");
  await expect(b.locator(".chat .messages li").last()).toHaveText("Ann: hello from Ann");

  // A leaves: B's roster shrinks
  await a.context().close();
  await expect(b.locator(".chat .roster li")).toHaveCount(1);
  await b.context().close();
});

test("the lobby lists the four rooms with their capacity", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".lobby .rooms li")).toHaveCount(4);
  await expect(page.locator('.lobby li[data-id="duel-4"] .count')).toContainText("/2");
});

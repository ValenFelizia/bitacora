import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";
import { serve } from "../src/server";
import { FakeEngine } from "./fake-engine";

// 1600×850 physical pixels at Windows scale 125% (devicePixelRatio 1.25).
const CSS_WIDTH = 1280;
const CSS_HEIGHT = 680;

function freePort() {
  return new Promise<number>((resolvePort, reject) => {
    const probe = createHttp();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolvePort(port));
    });
  });
}

async function metrics(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const welcome = document.querySelector("main.overflow-y-auto");
    const conversation = document.querySelector("main .overflow-y-auto");
    const works = document.querySelector("nav.overflow-y-auto");
    const deliverables = document.querySelector("aside.bg-surface .overflow-y-auto");
    const send = document.querySelector("button[aria-label='Enviar pedido']");
    return {
      dpr: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      clientHeight: doc.clientHeight,
      scrollHeight: doc.scrollHeight,
      welcome: welcome ? { client: welcome.clientHeight, scroll: welcome.scrollHeight } : null,
      conversation: conversation ? { client: conversation.clientHeight, scroll: conversation.scrollHeight } : null,
      works: works ? { client: works.clientHeight, scroll: works.scrollHeight } : null,
      deliverables: deliverables ? { client: deliverables.clientHeight, scroll: deliverables.scrollHeight } : null,
      sendBottom: send ? Math.round(send.getBoundingClientRect().bottom) : null,
    };
  });
}

function assertPageFits(
  box: { scrollHeight: number; clientHeight: number; innerHeight: number },
  label: string,
) {
  assert.ok(
    box.scrollHeight <= box.innerHeight + 1,
    `${label}: the document is ${box.scrollHeight}px and the window is ${box.innerHeight}px`,
  );
  assert.ok(
    box.clientHeight <= box.innerHeight + 1,
    `${label}: the page client height is ${box.clientHeight}px and the window is ${box.innerHeight}px`,
  );
}

async function setZoom(page: Page, zoom: string) {
  await page.evaluate((value) => {
    document.documentElement.style.zoom = value;
  }, zoom);
}

test("the window does not scroll at 125% scale, including zoom, welcome and the mobile drawer", async () => {
  await mkdir(".local", { recursive: true });
  const dir = await mkdtemp(resolve(".local/window-scroll-"));
  const webPort = await freePort();
  const origin = `http://127.0.0.1:${webPort}`;
  const engine = new FakeEngine();
  const server = await serve(engine, join(dir, "data"), 0, origin, join(dir, "agency"));
  const vite = await createServer({
    configFile: resolve("web/vite.config.ts"),
    root: resolve("web"),
    server: {
      host: "127.0.0.1",
      port: webPort,
      strictPort: true,
      proxy: {
        "/ws": { target: `http://127.0.0.1:${server.port}`, ws: true, changeOrigin: true },
      },
    },
  });
  await vite.listen();
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: CSS_WIDTH, height: CSS_HEIGHT },
      deviceScaleFactor: 1.25,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(origin);
    await page.getByRole("heading", { name: "¿Cómo se llama tu agencia?" }).waitFor();

    const opened = await metrics(page);
    assert.equal(opened.dpr, 1.25);
    assert.equal(opened.innerWidth, CSS_WIDTH);
    assert.equal(opened.innerHeight, CSS_HEIGHT);
    assert.equal(Math.round(opened.innerWidth * opened.dpr), 1600);
    assert.equal(Math.round(opened.innerHeight * opened.dpr), 850);
    assertPageFits(opened, "welcome at 125%");

    // Zoom at 125% makes 100dvh taller than the window. The page still must not scroll.
    await setZoom(page, "1.25");
    assertPageFits(await metrics(page), "welcome zoomed to 125%");
    await setZoom(page, "");

    await page.setViewportSize({ width: CSS_WIDTH, height: 320 });
    const short = await metrics(page);
    assertPageFits(short, "short welcome");
    assert.ok(short.welcome, "welcome scroller missing");
    assert.ok(
      short.welcome.scroll > short.welcome.client + 1,
      "the welcome scrolls inside itself",
    );

    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    await page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }).click();
    await page.getByRole("heading", { name: "Nuevo trabajo" }).waitFor();
    assertPageFits(await metrics(page), "app at 125%");

    await setZoom(page, "1.25");
    const zoomed = await metrics(page);
    assertPageFits(zoomed, "app zoomed to 125%");
    assert.ok(zoomed.sendBottom !== null && zoomed.sendBottom <= zoomed.innerHeight + 1, "the send button stays on screen");
    await setZoom(page, "");

    await page.evaluate(() => {
      const chat = document.querySelector("main .overflow-y-auto");
      const chatBlock = document.createElement("div");
      chatBlock.style.height = "4000px";
      chat?.appendChild(chatBlock);
      const list = document.querySelector("nav.overflow-y-auto");
      const listBlock = document.createElement("div");
      listBlock.style.cssText = "height:3000px;flex-shrink:0";
      list?.appendChild(listBlock);
      const panel = document.querySelector("aside.bg-surface .overflow-y-auto");
      const panelBlock = document.createElement("div");
      panelBlock.style.cssText = "height:3500px;flex-shrink:0";
      panel?.appendChild(panelBlock);
    });
    const tall = await metrics(page);
    assertPageFits(tall, "tall panels");
    assert.ok(tall.conversation && tall.conversation.scroll > tall.conversation.client + 1, `the conversation scrolls inside ${JSON.stringify(tall)}`);
    assert.ok(tall.works && tall.works.scroll > tall.works.client + 1, `the work list scrolls inside ${JSON.stringify(tall)}`);
    assert.ok(tall.deliverables && tall.deliverables.scroll > tall.deliverables.client + 1, `deliverables scroll inside ${JSON.stringify(tall)}`);

    await setZoom(page, "1.25");
    assertPageFits(await metrics(page), "tall panels zoomed to 125%");
    await setZoom(page, "");

    await page.setViewportSize({ width: CSS_WIDTH, height: 900 });
    assertPageFits(await metrics(page), "taller window");
    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    assertPageFits(await metrics(page), "restored window");

    await page.getByRole("button", { name: "Traer chats de Codex" }).click();
    await page.getByRole("heading", { name: "Traer chats de Codex" }).waitFor();
    assertPageFits(await metrics(page), "codex dialog");
    await page.getByRole("dialog").getByRole("button", { name: "Cerrar" }).click();

    await page.setViewportSize({ width: 400, height: 700 });
    assert.ok(400 < 960);
    await page.getByRole("button", { name: "Abrir trabajos" }).click();
    await page.getByRole("button", { name: "Cerrar menú" }).waitFor();
    await page.evaluate(() => {
      const list = document.querySelector("nav.overflow-y-auto");
      const block = document.createElement("div");
      block.style.cssText = "height:2400px;flex-shrink:0";
      list?.appendChild(block);
    });
    const drawer = await metrics(page);
    assertPageFits(drawer, "mobile drawer");
    assert.ok(drawer.works && drawer.works.scroll > drawer.works.client + 1, `the drawer list scrolls inside ${JSON.stringify(drawer.works)}`);
    await page.getByRole("button", { name: "Cerrar menú" }).click();

    await page.getByRole("button", { name: "Ver lo que está para mandar" }).click();
    await page.getByRole("button", { name: "Cerrar panel" }).waitFor();
    await page.evaluate(() => {
      const panel = document.querySelector("aside.bg-surface .overflow-y-auto");
      const block = document.createElement("div");
      block.style.cssText = "height:2400px;flex-shrink:0";
      panel?.appendChild(block);
    });
    const mobilePanel = await metrics(page);
    assertPageFits(mobilePanel, "mobile deliverables");
    assert.ok(
      mobilePanel.deliverables && mobilePanel.deliverables.scroll > mobilePanel.deliverables.client + 1,
      `mobile deliverables scroll inside ${JSON.stringify(mobilePanel.deliverables)}`,
    );
  } finally {
    await browser.close();
    await vite.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

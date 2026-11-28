import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { createServer, type ProxyOptions, type ViteDevServer } from "vite";
import { serve } from "../src/server";
import { WorkspaceSelection } from "../src/workspace-selection";
import type { CodexHistory } from "../src/codex/history";
import { FakeEngine } from "./fake-engine";

// 1600×850 physical pixels at Windows scale 125% (devicePixelRatio 1.25).
const CSS_WIDTH = 1280;
const CSS_HEIGHT = 680;

// CSS zoom on the root is what makes 100dvh taller than the window.
// Emulation.setPageScaleFactor only shrinks the visual viewport and leaves 100dvh equal to it.
async function setZoom(page: Page, zoom: string) {
  await page.evaluate((value) => {
    document.documentElement.style.zoom = value;
  }, zoom);
}

function devProxy(ws: boolean): ProxyOptions {
  return { target: "http://127.0.0.1:9", changeOrigin: true, ws };
}

function chats(): Awaited<ReturnType<CodexHistory["list"]>> {
  return Array.from({ length: 40 }, (_, index) => ({
    id: `chat-${index}`,
    title: `Chat ${index + 1} de la agencia, con un título largo para ocupar alto`,
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
    folder: "Agencia",
    sameFolder: false,
  }));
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

async function assertInside(locator: Locator, label: string) {
  const box = await locator.boundingBox();
  assert.ok(box, `${label} is not visible`);
  const innerHeight = await locator.page().evaluate(() => window.innerHeight);
  assert.ok(box.y >= -1, `${label} starts at ${Math.round(box.y)}px, above the window`);
  assert.ok(
    box.y + box.height <= innerHeight + 1,
    `${label} ends at ${Math.round(box.y + box.height)}px and the window is ${innerHeight}px`,
  );
  return box;
}

const pdf = Buffer.from(
  "%PDF-1.1\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Count 1 /Kids [3 0 R] >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n",
);

test("the window does not scroll at 125% scale, and dialogs stay inside it", async () => {
  await mkdir(".local", { recursive: true });
  const dir = await mkdtemp(resolve(".local/window-scroll-"));
  const engine = new FakeEngine();
  engine.catalogue = Array.from({ length: 16 }, (_, index) => ({
    id: `modelo-prueba-${index}`,
    displayName: `Modelo ${index + 1}`,
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
    isDefault: index === 0,
  }));
  const history = { list: async () => chats() } as unknown as CodexHistory;
  let vite: ViteDevServer | undefined;
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let browser: Browser | undefined;
  const wsProxy = devProxy(true);
  const templatesProxy = devProxy(false);
  try {
  vite = await createServer({
    configFile: resolve("web/vite.config.ts"),
    root: resolve("web"),
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: true,
      proxy: {
        "/ws": wsProxy,
        "/templates": templatesProxy,
      },
    },
  });
  await vite.listen();
  const bound = vite.httpServer?.address();
  if (!bound || typeof bound === "string") throw new Error("Vite did not bind a port");
  const origin = `http://127.0.0.1:${bound.port}`;
  const agency = join(dir, "agency");
  const data = join(dir, "data");
  const selection = new WorkspaceSelection(agency, data);
  server = await serve(engine, data, 0, origin, agency, undefined, undefined, {
    selection,
    initial: selection.defaultChoice,
    engineFor: () => engine,
  }, history);
  const api = `http://127.0.0.1:${server.port}`;
  wsProxy.target = api;
  templatesProxy.target = api;
  const proxy = vite.config.server.proxy;
  if (proxy && typeof proxy["/ws"] === "object") proxy["/ws"].target = api;
  if (proxy && typeof proxy["/templates"] === "object") proxy["/templates"].target = api;
  browser = await chromium.launch({ channel: "msedge", headless: true });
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

    await setZoom(page, "1.25");
    assertPageFits(await metrics(page), "welcome zoomed to 125%");
    await setZoom(page, "");

    await page.setViewportSize({ width: CSS_WIDTH, height: 320 });
    const short = await metrics(page);
    assertPageFits(short, "short welcome");
    assert.ok(short.welcome, "welcome scroller missing");
    assert.ok(short.welcome.scroll > short.welcome.client + 1, "the welcome scrolls inside itself");

    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    await page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }).click();
    await page.getByRole("heading", { name: "Nuevo trabajo" }).waitFor();
    assertPageFits(await metrics(page), "app at 125%");

    await setZoom(page, "1.25");
    const zoomed = await metrics(page);
    assertPageFits(zoomed, "app zoomed to 125%");
    assert.ok(zoomed.sendBottom !== null && zoomed.sendBottom <= zoomed.innerHeight + 1, "the send button stays on screen");

    await page.getByLabel("Tu pedido").fill(`${"Línea de la conversación. ".repeat(12)}\n`.repeat(30));
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await page.getByText("Línea de la conversación.").waitFor();
    await page.waitForFunction(() => {
      const conversation = document.querySelector("main .overflow-y-auto");
      if (!conversation) return false;
      const room = conversation.scrollHeight - conversation.clientHeight;
      return room > 100 && conversation.scrollTop + 2 >= room;
    });
    const followed = await page.evaluate(() => {
      const conversation = document.querySelector("main .overflow-y-auto");
      return {
        doc: document.documentElement.scrollTop,
        body: document.body.scrollTop,
        conversation: conversation ? conversation.scrollTop : -1,
        conversationScroll: conversation ? conversation.scrollHeight - conversation.clientHeight : -1,
      };
    });
    assert.equal(followed.doc, 0, `the page jumped while following the conversation ${JSON.stringify(followed)}`);
    assert.equal(followed.body, 0, `the page jumped while following the conversation ${JSON.stringify(followed)}`);
    assert.ok(
      followed.conversation > 100 && followed.conversation + 2 >= followed.conversationScroll,
      `the conversation did not follow the new message ${JSON.stringify(followed)}`,
    );
    engine.emit({ type: "finished", conversationId: "conversation-1", status: "completed" });

    const menuButton = page.getByRole("button", { name: /Cambiar modelo/ });
    await menuButton.click();
    const menu = page.getByRole("menu", { name: "Elegir modelo" });
    await menu.waitFor();
    const menuBox = await assertInside(menu, "model menu");
    const menuScroll = await menu.evaluate((element) => ({
      client: element.clientHeight,
      scroll: element.scrollHeight,
    }));
    assert.ok(menuScroll.client > 80, `the model menu is ${menuScroll.client}px tall`);
    assert.ok(menuScroll.scroll > menuScroll.client + 1, `the model menu does not scroll (${menuBox.height}px)`);
    assert.ok(menuBox.y + menuBox.height <= zoomed.innerHeight + 1);
    await page.keyboard.press("Escape");
    await setZoom(page, "");

    await page.evaluate(() => {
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

    await page.setViewportSize({ width: CSS_WIDTH, height: 520 });
    await setZoom(page, "1.25");
    await page.getByRole("button", { name: "Traer chats de Codex" }).click();
    const dialog = page.getByRole("dialog", { name: "Traer chats de Codex" });
    await dialog.getByRole("checkbox").nth(10).waitFor();
    await assertInside(dialog.getByRole("button", { name: "Cerrar", exact: true }), "close chats");
    await assertInside(dialog.getByRole("button", { name: "Traer seleccionados" }), "import chats");
    const list = dialog.locator(".overflow-y-auto");
    const listBox = await list.evaluate((element) => ({ client: element.clientHeight, scroll: element.scrollHeight }));
    assert.ok(listBox.client > 80, `the chat list is ${listBox.client}px tall`);
    assert.ok(listBox.scroll > listBox.client + 1, "the chat list scrolls inside the dialog");
    const dialogBox = await dialog.evaluate((element) => ({ client: element.clientHeight, scroll: element.scrollHeight }));
    assert.ok(dialogBox.scroll <= dialogBox.client + 1, `the dialog itself scrolls (${dialogBox.scroll}px in ${dialogBox.client}px)`);
    assertPageFits(await metrics(page), "codex dialog");
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await setZoom(page, "");
    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });

    await page.getByLabel("Qué querés ver en el panel").selectOption("templates");
    await page.getByRole("button", { name: "Sumar plantilla" }).waitFor();
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 2200;
      const context = canvas.getContext("2d");
      if (!context) return "";
      context.fillStyle = "#d4612a";
      context.fillRect(0, 0, 80, 2200);
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    });
    assert.ok(png, "could not draw the preview image");
    await writeFile(join(dir, "alta.png"), Buffer.from(png, "base64"));
    await writeFile(join(dir, "nota.pdf"), pdf);
    await page.getByRole("button", { name: "Sumar plantilla" }).click();
    const imageForm = page.getByRole("group", { name: "Sumar plantilla" });
    await imageForm.getByRole("textbox").first().fill("Foto alta");
    await imageForm.locator("textarea").fill("Para ver que la foto entra en la ventana");
    await imageForm.locator("input[type=file]").setInputFiles(join(dir, "alta.png"));
    await imageForm.getByRole("button", { name: "Guardar" }).click();
    await page.getByRole("button", { name: "Ver alta.png" }).waitFor();
    await setZoom(page, "1.25");
    await page.getByRole("button", { name: "Ver alta.png" }).click();
    const imagePreview = page.getByRole("dialog", { name: "alta.png" });
    await imagePreview.getByRole("img", { name: "alta.png" }).waitFor();
    await assertInside(imagePreview, "image preview");
    await assertInside(imagePreview.getByRole("button", { name: "Cerrar vista previa" }), "close image preview");
    await assertInside(imagePreview.getByRole("button", { name: "Descargar" }), "download image");
    await assertInside(imagePreview.getByRole("img", { name: "alta.png" }), "preview image");
    await imagePreview.getByRole("button", { name: "Cerrar vista previa" }).click();

    await page.getByRole("button", { name: "Sumar plantilla" }).click();
    const pdfForm = page.getByRole("group", { name: "Sumar plantilla" });
    await pdfForm.getByRole("textbox").first().fill("Nota");
    await pdfForm.locator("textarea").fill("Para ver que el PDF entra en la ventana");
    await pdfForm.locator("input[type=file]").setInputFiles(join(dir, "nota.pdf"));
    await pdfForm.getByRole("button", { name: "Guardar" }).click();
    await page.getByRole("button", { name: "Ver nota.pdf" }).click();
    const pdfPreview = page.getByRole("dialog", { name: "nota.pdf" });
    const frame = pdfPreview.locator("iframe");
    await frame.waitFor();
    const frameBox = await assertInside(frame, "pdf preview");
    assert.ok(frameBox.height > 120, `the pdf preview is ${Math.round(frameBox.height)}px tall`);
    await assertInside(pdfPreview.getByRole("button", { name: "Cerrar vista previa" }), "close pdf preview");
    await assertInside(pdfPreview.getByRole("button", { name: "Descargar" }), "download pdf");
    assertPageFits(await metrics(page), "file preview zoomed to 125%");
    await pdfPreview.getByRole("button", { name: "Cerrar vista previa" }).click();
    await setZoom(page, "");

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
    await browser?.close();
    await vite?.close();
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

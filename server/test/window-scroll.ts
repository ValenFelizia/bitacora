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

let codexChats: Awaited<ReturnType<CodexHistory["list"]>> = [];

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
    const conversation = document.querySelector("[data-scroller=conversation]") || document.querySelector("main .overflow-y-auto");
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

async function assertOutsideList(locator: Locator, label: string) {
  await assertInside(locator, label);
  const inList = await locator.evaluate((element) => Boolean(element.closest(".overflow-y-auto")));
  assert.equal(inList, false, `${label} is inside the scrolling list`);
}

async function assertWindowStill(page: Page, label: string) {
  const box = await page.evaluate(() => {
    const root = document.getElementById("root");
    const grid = document.querySelector("#root .grid.h-full");
    return {
      doc: document.documentElement.scrollTop,
      body: document.body.scrollTop,
      root: root ? root.scrollTop : -1,
      grid: grid instanceof HTMLElement ? grid.scrollTop : -1,
    };
  });
  assert.equal(box.doc, 0, `${label}: html scrolled to ${box.doc}px`);
  assert.equal(box.body, 0, `${label}: body scrolled to ${box.body}px`);
  assert.equal(box.root, 0, `${label}: #root scrolled to ${box.root}px`);
  assert.equal(box.grid, 0, `${label}: the app grid scrolled to ${box.grid}px`);
}

function conversationScroller(page: Page) {
  return page.locator("[data-scroller=conversation], main .overflow-y-auto").first();
}

async function galleryScroller(page: Page) {
  const named = page.locator("[data-scroller=gallery]");
  if (await named.count()) return named;
  return conversationScroller(page);
}

async function scrollBox(locator: Locator) {
  return locator.evaluate((element) => ({
    top: element.scrollTop,
    room: element.scrollHeight - element.clientHeight,
  }));
}

function assertAtEnd(box: { top: number; room: number }, label: string) {
  assert.ok(
    box.room > 100 && box.top + 2 >= box.room,
    `${label}: ${box.top}px of ${box.room}px`,
  );
}

async function assertPreviewFits(dialog: Locator, label: string) {
  const image = dialog.getByRole("img");
  await image.waitFor();
  const count = dialog.getByText(/\d+ de \d+/);
  const download = dialog.getByRole("button", { name: "Descargar" });
  const imageBox = await assertInside(image, `${label} image`);
  const countBox = await assertInside(count, `${label} count`);
  const downloadBox = await assertInside(download, `${label} download`);
  await assertInside(dialog.getByRole("button", { name: "Cerrar vista previa" }), `${label} close`);
  assert.ok(countBox.y + countBox.height <= imageBox.y + 1, `${label}: the count overlaps the image`);
  assert.ok(imageBox.y + imageBox.height <= downloadBox.y + 1, `${label}: the image overlaps the footer`);
  assert.ok(imageBox.height > 40, `${label}: the image is ${Math.round(imageBox.height)}px`);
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
  codexChats = chats();
  let releaseImport = () => {};
  const history = {
    list: async () => codexChats,
    import: async (
      ids: string[],
      signal: AbortSignal,
      accept: (chat: {
        id: string;
        title: string;
        date: string;
        folder: string;
        sameFolder: boolean;
        createdAt: string;
        messages: { id: string; role: "user"; text: string }[];
        rollout: string;
      }) => void,
    ) => {
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const finish = () => resolve();
        signal.addEventListener("abort", finish, { once: true });
        releaseImport = () => {
          signal.removeEventListener("abort", finish);
          resolve();
        };
      });
      if (signal.aborted) return [...ids];
      for (const id of ids) {
        const chat = chats().find((item) => item.id === id);
        if (!chat) continue;
        accept({
          id: chat.id,
          title: chat.title,
          date: chat.date,
          folder: chat.folder,
          sameFolder: chat.sameFolder,
          createdAt: chat.date,
          messages: Array.from({ length: 24 }, (_, line) => ({
            id: `${chat.id}-${line}`,
            role: "user" as const,
            text: `Línea ${line} del chat traído. `.repeat(6),
          })),
          rollout: `${chat.id}.jsonl`,
        });
      }
      return ["chat-missing"];
    },
  } as unknown as CodexHistory;
  let vite: ViteDevServer | undefined;
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let browser: Browser | undefined;
  const wsProxy = devProxy(true);
  const templatesProxy = devProxy(false);
  const filesProxy = devProxy(false);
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
        "/files": filesProxy,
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
  filesProxy.target = api;
  const proxy = vite.config.server.proxy;
  if (proxy && typeof proxy["/ws"] === "object") proxy["/ws"].target = api;
  if (proxy && typeof proxy["/templates"] === "object") proxy["/templates"].target = api;
  if (proxy && typeof proxy["/files"] === "object") proxy["/files"].target = api;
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
    await assertInside(page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }), "skip welcome");
    await assertInside(page.getByRole("button", { name: "Seguir" }), "continue welcome");

    await setZoom(page, "1.25");
    assertPageFits(await metrics(page), "welcome zoomed to 125%");
    await assertInside(page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }), "skip welcome zoomed");
    await assertInside(page.getByRole("button", { name: "Seguir" }), "continue welcome zoomed");
    await setZoom(page, "");

    await page.setViewportSize({ width: CSS_WIDTH, height: 320 });
    const short = await metrics(page);
    assertPageFits(short, "short welcome");
    assert.ok(short.welcome, "welcome scroller missing");
    assert.ok(short.welcome.scroll > short.welcome.client + 1, "the welcome scrolls inside itself");
    await page.evaluate(() => {
      const welcome = document.querySelector("main.overflow-y-auto");
      if (welcome) welcome.scrollTop = welcome.scrollHeight;
    });
    await assertInside(page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }), "skip welcome short");
    await assertInside(page.getByRole("button", { name: "Seguir" }), "continue welcome short");
    const welcomeScroll = await page.evaluate(() => ({
      doc: document.documentElement.scrollTop,
      body: document.body.scrollTop,
      root: document.getElementById("root")?.scrollTop ?? -1,
    }));
    assert.equal(welcomeScroll.doc, 0, "the short welcome moved the page");
    assert.equal(welcomeScroll.body, 0, "the short welcome moved the body");
    assert.equal(welcomeScroll.root, 0, "the short welcome moved #root");

    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    await page.getByRole("button", { name: "Saltear las preguntas de la bienvenida" }).click();
    await page.getByRole("heading", { name: "Nuevo trabajo" }).waitFor();
    assert.equal(
      await page.locator("#root .grid.h-full").evaluate((element) => element.classList.contains("min-h-0")),
      false,
      "the app grid is not a flex child, so min-h-0 does nothing there",
    );
    assertPageFits(await metrics(page), "app at 125%");
    await assertInside(page.getByLabel("Tu pedido"), "composer");
    await assertInside(page.getByRole("button", { name: "Enviar pedido" }), "send button");

    await setZoom(page, "1.25");
    const zoomed = await metrics(page);
    assertPageFits(zoomed, "app zoomed to 125%");
    await assertInside(page.getByLabel("Tu pedido"), "composer zoomed");
    await assertInside(page.getByRole("button", { name: "Enviar pedido" }), "send button zoomed");

    await page.getByLabel("Tu pedido").fill(`${"Línea de la conversación. ".repeat(12)}\n`.repeat(30));
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await page.getByText("Línea de la conversación.").waitFor();
    await assertInside(page.getByLabel("Tu pedido"), "composer after the message");
    await assertInside(page.getByRole("button", { name: /Enviar pedido|Pausar pedido/ }), "send or pause after the message");
    await page.waitForFunction(() => {
      const conversation = document.querySelector("[data-scroller=conversation]") || document.querySelector("main .overflow-y-auto");
      if (!conversation) return false;
      const room = conversation.scrollHeight - conversation.clientHeight;
      return room > 100 && conversation.scrollTop + 2 >= room;
    });
    const followed = await page.evaluate(() => {
      const conversation = document.querySelector("[data-scroller=conversation]") || document.querySelector("main .overflow-y-auto");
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
    await assertWindowStill(page, "after the first message");
    await assertInside(page.getByRole("button", { name: "Pausar pedido" }), "pause after the message");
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

    const conversation = conversationScroller(page);
    await conversation.evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "aside",
      text: "Nota aparte. ".repeat(40),
      delta: false,
    });
    await page.waitForFunction(() => {
      const conversation = document.querySelector("[data-scroller=conversation]") || document.querySelector("main .overflow-y-auto");
      return conversation?.textContent?.includes("Nota aparte.") ?? false;
    });
    const stayed = await conversation.evaluate((element) => element.scrollTop);
    assert.ok(stayed < 40, `the conversation jumped to ${stayed}px while reading above`);

    const parked = await conversation.evaluate((element) => {
      const room = element.scrollHeight - element.clientHeight;
      const top = Math.max(0, room - 40);
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
      return top;
    });
    assert.ok(parked > 100, `could not park just above the end (${parked}px)`);
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "stream",
      text: "Primera parte. ".repeat(30),
      delta: false,
    });
    await page.getByText("Primera parte.").waitFor();
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "stream",
      text: " y la segunda parte. ".repeat(30),
      delta: true,
    });
    await page.getByText("y la segunda parte.").waitFor();
    const held = await scrollBox(conversation);
    assert.ok(
      Math.abs(held.top - parked) < 8,
      `a short scroll up jumped from ${parked}px to ${held.top}px`,
    );
    await conversation.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
    });
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "stream",
      text: " hasta el final.",
      delta: true,
    });
    await page.getByText("hasta el final.").waitFor();
    assertAtEnd(await scrollBox(conversation), "back at the end, the conversation follows");

    await conversation.hover();
    await page.mouse.wheel(0, -40);
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "stream",
      text: " Una línea más.",
      delta: true,
    });
    await page.getByText("Una línea más.").waitFor();
    const afterWheel = await scrollBox(conversation);
    assert.ok(
      afterWheel.top + 2 < afterWheel.room,
      `one wheel step up from the end was pulled back: ${afterWheel.top}px of ${afterWheel.room}px`,
    );

    await conversation.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
    });
    await conversation.evaluate((element) => {
      const late = document.createElement("div");
      late.dataset.late = "";
      late.style.height = "240px";
      element.firstElementChild?.append(late);
    });
    await page.waitForFunction(() => {
      const element = document.querySelector("[data-scroller=conversation]");
      return !!element && element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
    });
    await conversation.evaluate((element) => element.querySelector("[data-late]")?.remove());

    await conversation.evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await page.getByLabel("Tu pedido").fill("Mi mensaje");
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await page.waitForFunction(() => {
      const conversation = document.querySelector("[data-scroller=conversation]") || document.querySelector("main .overflow-y-auto");
      const box = document.querySelector("#request");
      return (conversation?.textContent?.includes("Mi mensaje") ?? false)
        && box instanceof HTMLTextAreaElement
        && box.value === "";
    });
    const followedOwn = await conversation.evaluate((element) => ({
      top: element.scrollTop,
      room: element.scrollHeight - element.clientHeight,
    }));
    assert.ok(
      followedOwn.room > 100 && followedOwn.top + 2 >= followedOwn.room,
      `the person's message stayed at ${followedOwn.top}px of ${followedOwn.room}px`,
    );
    engine.emit({ type: "detail", conversationId: "conversation-1", text: "Detalle del cierre." });
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "cierre",
      text: "Respuesta para cerrar. ".repeat(20),
      delta: false,
    });
    await page.getByText("Respuesta para cerrar.").waitFor();
    assertAtEnd(await scrollBox(conversation), "the reply is followed to the end");
    engine.emit({ type: "finished", conversationId: "conversation-1", status: "completed" });
    await page.getByRole("button", { name: "Enviar pedido" }).waitFor();
    await page.getByText("Listo.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Copiar mensaje" }).last().waitFor();
    await page.getByRole("button", { name: "Ver detalle" }).waitFor();
    assertAtEnd(await scrollBox(conversation), "after the reply ends");
    await assertWindowStill(page, "after more messages");

    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "tabla-ancha",
      text: [
        "| Hotel | Ciudad | Habitación | Régimen | Tarifa | Impuestos | Total | Vigencia |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
        "| Hotel Cataratas del Iguazú | Puerto Iguazú | Doble superior vista al río | Desayuno | USD 180 | USD 21 | USD 201 | Del 12 al 18 de marzo |",
        "| Hotel Belmond | Cataratas | Suite con balcón y pileta | Media pensión | USD 420 | USD 50 | USD 470 | Del 12 al 18 de marzo |",
      ].join("\n"),
      delta: false,
    });
    await page.locator(".markdown th", { hasText: "Habitación" }).waitFor();
    await conversation.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const wideTable = await page.evaluate(() => {
      const doc = document.documentElement;
      const scroller = document.querySelector("[data-scroller=conversation]");
      const wrap = document.querySelector(".markdown .table-scroll");
      const table = wrap?.querySelector("table");
      if (!(scroller instanceof HTMLElement) || !(wrap instanceof HTMLElement) || !(table instanceof HTMLElement)) return null;
      const scrollerBox = scroller.getBoundingClientRect();
      const wrapBox = wrap.getBoundingClientRect();
      return {
        docScrollWidth: doc.scrollWidth,
        docClientWidth: doc.clientWidth,
        conversationScrollWidth: scroller.scrollWidth,
        conversationClientWidth: scroller.clientWidth,
        tableWidth: table.scrollWidth,
        wrapClientWidth: wrap.clientWidth,
        wrapLeft: wrapBox.left,
        wrapRight: wrapBox.right,
        conversationLeft: scrollerBox.left,
        conversationRight: scrollerBox.right,
        headers: table.querySelectorAll("th").length,
      };
    });
    assert.ok(wideTable, "wide table missing");
    assert.equal(wideTable.headers, 8);
    assert.ok(
      wideTable.docScrollWidth <= wideTable.docClientWidth + 1,
      `the page is ${wideTable.docScrollWidth}px wide and the window is ${wideTable.docClientWidth}px`,
    );
    assert.ok(
      wideTable.conversationScrollWidth <= wideTable.conversationClientWidth + 1,
      `the conversation is ${wideTable.conversationScrollWidth}px in ${wideTable.conversationClientWidth}px`,
    );
    assert.ok(
      wideTable.tableWidth > wideTable.wrapClientWidth + 8,
      `the table is ${wideTable.tableWidth}px in a ${wideTable.wrapClientWidth}px frame`,
    );
    assert.ok(wideTable.wrapLeft >= wideTable.conversationLeft - 1, "the table frame starts outside the conversation");
    assert.ok(wideTable.wrapRight <= wideTable.conversationRight + 1, "the table frame ends outside the conversation");
    await assertWindowStill(page, "wide table");
    assertPageFits(await metrics(page), "wide table");
    const wideFrame = page.getByRole("region", { name: "Tabla: Hotel, Ciudad, Habitación, Régimen, Tarifa, Impuestos, Total, Vigencia" });
    await wideFrame.waitFor();
    assert.equal(await wideFrame.getAttribute("tabindex"), "0", "a table that overflows can take the focus");

    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "tabla-itinerario",
      text: [
        "| Día | Plan |",
        "| --- | --- |",
        `| 1 | ${"Llegada al aeropuerto, traslado al hotel, almuerzo libre y paseo por la costanera. ".repeat(4).trim()} |`,
      ].join("\n"),
      delta: false,
    });
    const itinerary = page.getByRole("region", { name: "Tabla: Día, Plan" });
    await itinerary.waitFor();
    const longCell = await itinerary.locator("td").nth(1).evaluate((cell) => {
      const box = cell.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(cell).lineHeight) || 20;
      return { width: box.width, lines: box.height / line };
    });
    assert.ok(longCell.width < 400, `a long cell is ${longCell.width}px wide`);
    assert.ok(longCell.lines > 3, `a long cell kept ${longCell.lines.toFixed(1)} lines`);
    assert.equal(await itinerary.getAttribute("tabindex"), null, "a table that fits does not add a tab stop");

    await page.getByRole("button", { name: "Galería" }).click();
    await page.getByRole("heading", { name: "Todo lo que armamos" }).waitFor();
    const openGallery = await galleryScroller(page);
    await openGallery.evaluate((element) => {
      const block = document.createElement("div");
      block.style.cssText = "height:2400px;flex-shrink:0";
      element.appendChild(block);
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "while-gallery",
      text: "Esto no mueve la galería.",
      delta: false,
    });
    engine.emit({ type: "title", conversationId: "conversation-1", title: "Cataratas del Iguazú" });
    const renamed = page.getByRole("button", { name: /^Cataratas del Iguazú/ });
    await renamed.waitFor();
    const galleryTop = await openGallery.evaluate((element) => element.scrollTop);
    assert.ok(galleryTop < 40, `the gallery jumped to ${galleryTop}px`);
    await openGallery.evaluate((element) => {
      for (const block of element.querySelectorAll("div")) {
        if (block instanceof HTMLElement && block.style.height === "2400px") block.remove();
      }
    });
    await renamed.click();
    await page.getByRole("heading", { name: "Cataratas del Iguazú" }).waitFor();

    const plates = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 1600;
      const context = canvas.getContext("2d");
      if (!context) return "";
      context.fillStyle = "#d4612a";
      context.fillRect(0, 0, 80, 1600);
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    });
    assert.ok(plates, "could not draw the gallery plates");
    const plateBytes = Buffer.from(plates, "base64");
    await page.getByLabel("Tu pedido").fill("Armá las placas");
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await page.getByText("Armá las placas").waitFor();
    for (let index = 1; index <= 9; index += 1) {
      await writeFile(join(dir, "agency", `placa-${index}.png`), plateBytes);
    }
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "placas",
      text: "Ahí van las placas.",
      delta: false,
    });
    await page.getByText("Ahí van las placas.").waitFor();
    assertAtEnd(await scrollBox(conversation), "before the plates land");
    engine.emit({ type: "detail", conversationId: "conversation-1", text: "Quedaron las placas." });
    engine.emit({ type: "finished", conversationId: "conversation-1", status: "completed" });
    await page.getByRole("button", { name: /Ver placa-1\.png/ }).waitFor();
    await page.getByText("Listo.", { exact: true }).waitFor();
    assertAtEnd(await scrollBox(conversation), "after the plates, the copy and Listo");

    const reading = await conversation.evaluate((element) => {
      const room = element.scrollHeight - element.clientHeight;
      const top = Math.round(room * 0.35);
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
      return top;
    });
    assert.ok(reading > 80, `the conversation is not parked in the middle (${reading}px)`);
    await page.getByRole("button", { name: "Galería" }).click();
    await page.getByRole("heading", { name: "Todo lo que armamos" }).waitFor();
    const gallery = await galleryScroller(page);
    await gallery.getByRole("button", { name: /Ver placa-9\.png/ }).first().waitFor();
    const galleryBox = await gallery.evaluate((element) => ({
      top: element.scrollTop,
      client: element.clientHeight,
      scroll: element.scrollHeight,
    }));
    assert.ok(
      galleryBox.scroll > galleryBox.client + 80,
      `the gallery does not scroll (${galleryBox.scroll} in ${galleryBox.client})`,
    );
    assert.ok(galleryBox.top < 2, `the gallery opened at ${galleryBox.top}px`);
    await gallery.evaluate((element) => {
      element.scrollTop = 180;
    });
    engine.emit({
      type: "message",
      conversationId: "conversation-1",
      id: "while-open",
      text: "La galería se queda.",
      delta: false,
    });
    await page.waitForFunction(() => document.body.textContent?.includes("La galería se queda.") ?? false);
    const galleryHeld = await gallery.evaluate((element) => element.scrollTop);
    assert.ok(Math.abs(galleryHeld - 180) < 8, `the gallery jumped to ${galleryHeld}px`);
    await gallery.getByRole("button", { name: /Ver placa-1\.png/ }).first().click();
    const platePreview = page.getByRole("dialog", { name: "placa-1.png" });
    await platePreview.getByText("1 de 9").waitFor();
    await assertPreviewFits(platePreview, "gallery plate");
    await page.setViewportSize({ width: CSS_WIDTH, height: 360 });
    await assertPreviewFits(platePreview, "gallery plate in a short window");
    await platePreview.getByRole("button", { name: "Cerrar vista previa" }).click();
    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    await gallery.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.getByRole("button", { name: /^Cataratas del Iguazú/ }).click();
    await page.getByRole("heading", { name: "Cataratas del Iguazú" }).waitFor();
    const restored = await scrollBox(conversation);
    assert.ok(
      Math.abs(restored.top - reading) < 8,
      `the conversation returned at ${restored.top}px instead of ${reading}px`,
    );

    await page.getByRole("button", { name: "Nuevo trabajo" }).click();
    await page.getByLabel("Tu pedido").fill(`${"Otro chat largo. ".repeat(12)}\n`.repeat(20));
    await page.getByRole("button", { name: "Enviar pedido" }).click();
    await conversation.getByText("Otro chat largo.").first().waitFor();
    await page.waitForFunction(() => {
      const scroller = document.querySelector("[data-scroller=conversation]")
        || document.querySelector("main .overflow-y-auto");
      if (!scroller) return false;
      const room = scroller.scrollHeight - scroller.clientHeight;
      return room > 100 && scroller.scrollTop + 2 >= room;
    });
    assertAtEnd(await scrollBox(conversation), "a new long chat opens at the end");
    engine.emit({ type: "finished", conversationId: "conversation-2", status: "completed" });
    await page.getByRole("button", { name: "Enviar pedido" }).waitFor();
    await page.getByRole("button", { name: /^Cataratas del Iguazú/ }).click();
    await page.getByRole("heading", { name: "Cataratas del Iguazú" }).waitFor();
    await page.getByRole("button", { name: /^Otro chat largo/ }).click();
    await conversation.getByText("Otro chat largo.").first().waitFor();
    assertAtEnd(await scrollBox(conversation), "switching back to the long chat opens at the end");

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
    await assertInside(page.getByLabel("Tu pedido"), "composer with a long conversation");
    await assertInside(page.getByRole("button", { name: "Enviar pedido" }), "send with a long conversation");
    await assertInside(page.getByLabel("Qué querés ver en el panel"), "deliverables header");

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
    await dialog.getByRole("checkbox").first().check();
    await dialog.getByRole("button", { name: "Traer seleccionados" }).click();
    const importing = dialog.getByText("Trayendo tus chats…");
    await importing.waitFor();
    await assertOutsideList(importing, "importing status");
    releaseImport();
    const imported = dialog.getByText("Ya podés abrir los chats desde Trabajos.");
    const importError = dialog.getByRole("alert");
    await imported.waitFor();
    await importError.waitFor();
    await assertOutsideList(imported, "imported status");
    await assertOutsideList(importError, "import error");
    await assertInside(dialog.getByRole("button", { name: "Cerrar", exact: true }), "close after status");
    await assertInside(dialog.getByRole("button", { name: "Traer seleccionados" }), "import after status");
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await setZoom(page, "");
    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });
    await page.getByRole("button", { name: /^Chat 1 de la agencia/ }).click();
    await page.getByText("Línea 23 del chat traído.").waitFor();
    assertAtEnd(await scrollBox(conversation), "an imported Codex chat opens at the end");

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

    await writeFile(join(dir, "nota.txt"), "Línea de la nota para leer en la vista previa.\n".repeat(40));
    await page.getByRole("button", { name: "Sumar plantilla" }).click();
    const textForm = page.getByRole("group", { name: "Sumar plantilla" });
    await textForm.getByRole("textbox").first().fill("Nota de texto");
    await textForm.locator("textarea").fill("Para ver que el texto entra en la ventana");
    await textForm.locator("input[type=file]").setInputFiles(join(dir, "nota.txt"));
    await textForm.getByRole("button", { name: "Guardar" }).click();
    await page.getByRole("button", { name: "Ver nota.txt" }).click();
    const textPreview = page.getByRole("dialog", { name: "nota.txt" });
    const textFrame = textPreview.locator("iframe");
    await textFrame.waitFor();
    const tallText = await assertInside(textFrame, "text preview");
    assert.ok(tallText.height > 280, `the text preview is ${Math.round(tallText.height)}px tall`);
    await assertInside(textPreview.getByRole("button", { name: "Cerrar vista previa" }), "close text preview");
    await assertInside(textPreview.getByRole("button", { name: "Descargar" }), "download text");
    await page.setViewportSize({ width: CSS_WIDTH, height: 360 });
    const shortText = await assertInside(textFrame, "text preview in a short window");
    await assertInside(textPreview.getByRole("button", { name: "Cerrar vista previa" }), "close text preview short");
    await assertInside(textPreview.getByRole("button", { name: "Descargar" }), "download text short");
    assert.ok(shortText.height > 40, `the short text preview is ${Math.round(shortText.height)}px`);
    await textPreview.getByRole("button", { name: "Cerrar vista previa" }).click();
    await page.setViewportSize({ width: CSS_WIDTH, height: CSS_HEIGHT });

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
    await assertInside(page.getByRole("button", { name: "Cerrar menú" }), "close works drawer");
    await assertInside(page.getByRole("button", { name: "Nuevo trabajo" }), "works drawer header");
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
    await assertInside(page.getByRole("button", { name: "Cerrar panel" }), "close deliverables");
    await assertInside(page.getByLabel("Qué querés ver en el panel"), "deliverables header narrow");
  } finally {
    releaseImport();
    await browser?.close();
    await vite?.close();
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

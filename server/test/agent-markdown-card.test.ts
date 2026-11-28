import { test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { AgentMarkdown } from "../../web/src/agent-markdown";

test("the file card offers open and download, and stays mounted when the revision changes", async () => {
  const dom = new Window({ url: "http://127.0.0.1:5173/" });
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = {
    window: globals.window,
    document: globals.document,
    HTMLElement: globals.HTMLElement,
    Element: globals.Element,
    Node: globals.Node,
    fetch: globals.fetch,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom as unknown as Window & typeof globalThis.window;
  globals.document = dom.document as unknown as Document;
  globals.HTMLElement = dom.HTMLElement as unknown as typeof HTMLElement;
  globals.Element = dom.Element as unknown as typeof Element;
  globals.Node = dom.Node as unknown as typeof Node;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const rootElement = dom.document.createElement("div");
  dom.document.body.appendChild(rootElement);
  let headCount = 0;
  let settledHeads = 0;
  const pendingHeads: Array<() => void> = [];
  const headUrls: string[] = [];
  let downloadSignal: AbortSignal | undefined;
  let releaseDownload: (() => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("remoto.pdf") || url.includes("agencia.com")) throw new Error("remote file was requested");
    if (init?.method === "HEAD") {
      headCount += 1;
      headUrls.push(url);
      if (headCount > 1) await new Promise<void>(resolve => { pendingHeads.push(resolve); });
      settledHeads += 1;
      return new Response(null, { status: 200, headers: { "content-type": "application/pdf" } });
    }
    downloadSignal = init?.signal ?? undefined;
    await new Promise<void>(resolve => { releaseDownload = resolve; });
    return new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } });
  }) as typeof fetch;

  const text = [
    "[Abrir o descargar la cotización de Natal para Flor](C:/Agencia/cotizacion.pdf)",
    "[El archivo remoto](file://servidor/compartido/remoto.pdf)",
    "[Codificado](file:///C%3A/Agencia/presupuesto.pdf)",
    '[Ver :codex-file-citation{path="C:/Agencia/nota.pdf"}](https://example.com)',
  ].join("\n\n");
  let root: Root | undefined;
  try {
    await act(async () => {
      root = createRoot(rootElement as never);
      root.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "secreto", fileRevision: 1 }));
    });
    const body = dom.document.body.textContent || "";
    assert.match(body, /Abrir o descargar la cotización de Natal para Flor/);
    assert.match(body, /El archivo remoto/);
    assert.doesNotMatch(body, /remoto\.pdf/);
    const download = dom.document.querySelector("[aria-label='Descargar cotizacion.pdf']") as unknown as HTMLButtonElement | null;
    const open = dom.document.querySelector("[aria-label='Abrir cotizacion.pdf']") as unknown as HTMLButtonElement | null;
    assert.ok(download);
    assert.ok(open);
    const quote = headUrls.map(url => new URL(url, "http://127.0.0.1"));
    assert.ok(quote.some(url => url.pathname === "/files" && url.searchParams.get("work") === "trabajo" && url.searchParams.get("reference") === "C:/Agencia/cotizacion.pdf"));
    assert.ok(quote.some(url => url.searchParams.get("reference") === "C:/Agencia/presupuesto.pdf"));
    const headsBeforeRevision = headCount;

    await act(async () => { download.click(); });
    assert.ok(downloadSignal);
    assert.equal(downloadSignal?.aborted, false);
    await act(async () => {
      root!.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "otro", fileRevision: 1 }));
    });
    assert.equal(downloadSignal?.aborted, false);
    await act(async () => {
      root!.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "otro", fileRevision: 2 }));
    });
    assert.equal(download.isConnected, true);
    assert.equal(dom.document.querySelector("[aria-label='Descargar cotizacion.pdf']"), download);
    assert.equal(downloadSignal?.aborted, false);
    assert.equal(download.textContent?.includes("Descargando"), true);
    assert.ok(headCount > headsBeforeRevision);
    const waiting = pendingHeads.splice(0);
    assert.ok(waiting.length > 1);
    for (const release of waiting) release();
    releaseDownload?.();
    await act(async () => { await Promise.resolve(); });
    assert.equal(settledHeads, headCount);

    const note = dom.document.querySelector("[aria-label='Abrir nota.pdf']") as unknown as HTMLButtonElement | null;
    assert.ok(note);
    assert.equal(note.closest("a"), null);
    const external = [...dom.document.querySelectorAll("a")].find(anchor => anchor.getAttribute("href") === "https://example.com");
    assert.ok(external);
    assert.equal(external.querySelector("button"), null);

    const openAgain = dom.document.querySelector("[aria-label='Abrir cotizacion.pdf']") as unknown as HTMLButtonElement;
    const beforeOpen = String(dom.location);
    await act(async () => { openAgain.click(); });
    assert.equal(String(dom.location), beforeOpen);
    const dialog = dom.document.querySelector("[role='dialog']");
    assert.ok(dialog);
    assert.match(dialog?.textContent || "", /cotizacion\.pdf/);
    assert.match(dialog?.textContent || "", /Descargar/);
  } finally {
    for (const release of pendingHeads) release();
    releaseDownload?.();
    await act(async () => { root?.unmount(); });
    Object.assign(globalThis, previous);
    await dom.close();
  }
});

test("a token change keeps the download and another file cancels it", async () => {
  const dom = new Window({ url: "http://127.0.0.1:5173/" });
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = {
    window: globals.window,
    document: globals.document,
    HTMLElement: globals.HTMLElement,
    Element: globals.Element,
    Node: globals.Node,
    fetch: globals.fetch,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom as unknown as Window & typeof globalThis.window;
  globals.document = dom.document as unknown as Document;
  globals.HTMLElement = dom.HTMLElement as unknown as typeof HTMLElement;
  globals.Element = dom.Element as unknown as typeof Element;
  globals.Node = dom.Node as unknown as typeof Node;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const rootElement = dom.document.createElement("div");
  dom.document.body.appendChild(rootElement);
  let downloadSignal: AbortSignal | undefined;
  let releaseDownload: (() => void) | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-type": "application/pdf" } });
    downloadSignal = init?.signal ?? undefined;
    await new Promise<void>(resolve => { releaseDownload = resolve; });
    return new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } });
  }) as typeof fetch;
  const text = "[Cotización](C:/Agencia/cotizacion.pdf)";
  let root: Root | undefined;
  try {
    await act(async () => {
      root = createRoot(rootElement as never);
      root.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "secreto", fileRevision: 1 }));
    });
    const download = dom.document.querySelector("[aria-label='Descargar cotizacion.pdf']") as unknown as HTMLButtonElement;
    await act(async () => { download.click(); });
    assert.equal(downloadSignal?.aborted, false);
    await act(async () => {
      root!.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "otro", fileRevision: 1 }));
    });
    assert.equal(downloadSignal?.aborted, false);
    await act(async () => {
      root!.render(createElement(AgentMarkdown, {
        text: "[Otra](C:/Agencia/otra.pdf)",
        workId: "trabajo",
        token: "otro",
        fileRevision: 1,
      }));
    });
    assert.equal(downloadSignal?.aborted, true);
  } finally {
    releaseDownload?.();
    await act(async () => { root?.unmount(); });
    Object.assign(globalThis, previous);
    await dom.close();
  }
});

test("opening a referred file previews pdf and image, and tells Fer to download the rest", async () => {
  const dom = new Window({ url: "http://127.0.0.1:5173/" });
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = {
    window: globals.window,
    document: globals.document,
    HTMLElement: globals.HTMLElement,
    Element: globals.Element,
    Node: globals.Node,
    fetch: globals.fetch,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom as unknown as Window & typeof globalThis.window;
  globals.document = dom.document as unknown as Document;
  globals.HTMLElement = dom.HTMLElement as unknown as typeof HTMLElement;
  globals.Element = dom.Element as unknown as typeof Element;
  globals.Node = dom.Node as unknown as typeof Node;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  let blobId = 0;
  URL.createObjectURL = () => `blob:preview-${blobId++}`;
  URL.revokeObjectURL = () => {};
  const rootElement = dom.document.createElement("div");
  dom.document.body.appendChild(rootElement);
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requested.push(`${init?.method || "GET"} ${url}`);
    const name = new URL(url, "http://127.0.0.1").searchParams.get("reference") || "";
    const type = name.endsWith(".pdf") ? "application/pdf"
      : name.endsWith(".png") ? "image/png"
      : "application/octet-stream";
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-type": type } });
    const body = name.endsWith(".png") ? "png" : name.endsWith(".html") ? "<h1>Pieza</h1>" : "%PDF-1.4";
    return new Response(body, { status: 200, headers: { "content-type": type } });
  }) as typeof fetch;
  const text = [
    ':codex-file-citation{path="salida/cotizacion.pdf"}',
    ':codex-file-citation{path="salida/foto.png"}',
    '::codex-inline-vis{file="salida/salida.html"}',
    ':codex-file-citation{path="salida/tabla.xlsx"}',
  ].join("\n\n");
  let root: Root | undefined;
  try {
    await act(async () => {
      root = createRoot(rootElement as never);
      root.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "secreto", fileRevision: 1 }));
    });
    async function open(name: string) {
      const button = dom.document.querySelector(`[aria-label='Abrir ${name}']`) as unknown as HTMLButtonElement;
      assert.ok(button, name);
      await act(async () => { button.click(); });
      await act(async () => { await Promise.resolve(); });
      return dom.document.querySelector("[role='dialog']");
    }
    const pdf = await open("cotizacion.pdf");
    assert.ok(pdf?.querySelector("iframe"));
    await act(async () => { (pdf?.querySelector("[aria-label='Cerrar vista previa']") as unknown as HTMLButtonElement).click(); });
    const image = await open("foto.png");
    assert.ok(image?.querySelector("img"));
    await act(async () => { (image?.querySelector("[aria-label='Cerrar vista previa']") as unknown as HTMLButtonElement).click(); });
    const html = await open("salida.html");
    assert.match(html?.textContent || "", /Descargalo para verlo/);
    assert.equal(html?.querySelector("img"), null);
    const other = await open("tabla.xlsx");
    assert.match(other?.textContent || "", /Descargalo para verlo/);
    assert.equal(other?.querySelector("img"), null);
    assert.equal(requested.some(url => url.includes("preview=1")), false);
  } finally {
    await act(async () => { root?.unmount(); });
    Object.assign(globalThis, previous);
    URL.createObjectURL = previous.createObjectURL;
    URL.revokeObjectURL = previous.revokeObjectURL;
    await dom.close();
  }
});

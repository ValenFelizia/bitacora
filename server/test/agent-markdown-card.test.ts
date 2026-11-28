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
  let releaseHead: (() => void) | undefined;
  const headUrls: string[] = [];
  let downloadSignal: AbortSignal | undefined;
  let releaseDownload: (() => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("remoto.pdf")) throw new Error("remote file was requested");
    if (init?.method === "HEAD") {
      headCount += 1;
      headUrls.push(url);
      if (headCount > 1) await new Promise<void>(resolve => { releaseHead = resolve; });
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
      root!.render(createElement(AgentMarkdown, { text, workId: "trabajo", token: "secreto", fileRevision: 2 }));
    });
    assert.equal(download.isConnected, true);
    assert.equal(dom.document.querySelector("[aria-label='Descargar cotizacion.pdf']"), download);
    assert.equal(downloadSignal?.aborted, false);
    assert.equal(download.textContent?.includes("Descargando"), true);
    releaseHead?.();
    releaseDownload?.();
    await act(async () => { await Promise.resolve(); });
    assert.ok(headCount >= headsBeforeRevision);

    const openAgain = dom.document.querySelector("[aria-label='Abrir cotizacion.pdf']") as unknown as HTMLButtonElement;
    const beforeOpen = String(dom.location);
    await act(async () => { openAgain.click(); });
    assert.equal(String(dom.location), beforeOpen);
    const dialog = dom.document.querySelector("[role='dialog']");
    assert.ok(dialog);
    assert.match(dialog?.textContent || "", /cotizacion\.pdf/);
    assert.match(dialog?.textContent || "", /Descargar/);
  } finally {
    releaseHead?.();
    releaseDownload?.();
    await act(async () => { root?.unmount(); });
    Object.assign(globalThis, previous);
    await dom.close();
  }
});

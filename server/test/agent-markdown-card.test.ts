import { test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { AgentMarkdown } from "../../web/src/agent-markdown";
import { FilePreviewModal } from "../../web/src/files";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
type Mount = (element: ReactElement) => Promise<void>;

async function withDom(fetcher: Fetcher, run: (dom: Window, mount: Mount, unmount: () => Promise<void>) => Promise<void>) {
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
  const objectUrls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  globals.window = dom as unknown as Window & typeof globalThis.window;
  globals.document = dom.document as unknown as Document;
  globals.HTMLElement = dom.HTMLElement as unknown as typeof HTMLElement;
  globals.Element = dom.Element as unknown as typeof Element;
  globals.Node = dom.Node as unknown as typeof Node;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => fetcher(String(input), init)) as typeof fetch;
  let blobId = 0;
  URL.createObjectURL = () => `blob:preview-${blobId++}`;
  URL.revokeObjectURL = () => {};
  const rootElement = dom.document.createElement("div");
  dom.document.body.appendChild(rootElement);
  const root = createRoot(rootElement as never);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => { root.unmount(); });
  };
  try {
    await run(dom, element => act(async () => { root.render(element); }), unmount);
  } finally {
    await unmount();
    Object.assign(globalThis, previous);
    URL.createObjectURL = objectUrls.create;
    URL.revokeObjectURL = objectUrls.revoke;
    await dom.close();
  }
}

function button(dom: Window, label: string) {
  return dom.document.querySelector(`[aria-label='${label}']`) as unknown as HTMLButtonElement | null;
}

const pdfHead = () => new Response(null, { status: 200, headers: { "content-type": "application/pdf" } });

test("the file card offers open and download, and stays mounted when the revision changes", async () => {
  let headCount = 0;
  let settledHeads = 0;
  const pendingHeads: Array<() => void> = [];
  const headUrls: string[] = [];
  let downloadSignal: AbortSignal | undefined;
  let releaseDownload: (() => void) | undefined;
  const text = [
    "[Abrir o descargar la cotización de Natal para Flor](C:/Agencia/cotizacion.pdf)",
    "[El archivo remoto](file://servidor/compartido/remoto.pdf)",
    "[Codificado](file:///C%3A/Agencia/presupuesto.pdf)",
    '[Ver :codex-file-citation{path="C:/Agencia/nota.pdf"}](https://example.com)',
  ].join("\n\n");
  await withDom(async (url, init) => {
    if (url.includes("remoto.pdf") || url.includes("agencia.com")) throw new Error("remote file was requested");
    if (init?.method === "HEAD") {
      headCount += 1;
      headUrls.push(url);
      if (headCount > 1) await new Promise<void>(resolve => { pendingHeads.push(resolve); });
      settledHeads += 1;
      return pdfHead();
    }
    downloadSignal = init?.signal ?? undefined;
    await new Promise<void>(resolve => { releaseDownload = resolve; });
    return new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } });
  }, async (dom, mount) => {
    try {
      await mount(createElement(AgentMarkdown, { text, workId: "trabajo", token: "secreto", fileRevision: 1 }));
      const body = dom.document.body.textContent || "";
      assert.match(body, /Abrir o descargar la cotización de Natal para Flor/);
      assert.match(body, /El archivo remoto/);
      assert.doesNotMatch(body, /remoto\.pdf/);
      const download = button(dom, "Descargar cotizacion.pdf");
      assert.ok(download);
      assert.ok(button(dom, "Abrir cotizacion.pdf"));
      const quote = headUrls.map(url => new URL(url, "http://127.0.0.1"));
      assert.ok(quote.some(url => url.pathname === "/files" && url.searchParams.get("work") === "trabajo" && url.searchParams.get("reference") === "C:/Agencia/cotizacion.pdf"));
      assert.ok(quote.some(url => url.searchParams.get("reference") === "C:/Agencia/presupuesto.pdf"));
      const headsBeforeRevision = headCount;

      await act(async () => { download.click(); });
      assert.equal(downloadSignal?.aborted, false);
      await mount(createElement(AgentMarkdown, { text, workId: "trabajo", token: "otro", fileRevision: 1 }));
      assert.equal(downloadSignal?.aborted, false);
      await mount(createElement(AgentMarkdown, { text, workId: "trabajo", token: "otro", fileRevision: 2 }));
      assert.equal(download.isConnected, true);
      assert.equal(button(dom, "Descargar cotizacion.pdf"), download);
      assert.equal(downloadSignal?.aborted, false);
      assert.equal(download.textContent?.includes("Descargando"), true);
      assert.ok(headCount > headsBeforeRevision);
      const waiting = pendingHeads.splice(0);
      assert.ok(waiting.length > 1);
      for (const release of waiting) release();
      releaseDownload?.();
      await act(async () => { await Promise.resolve(); });
      assert.equal(settledHeads, headCount);

      const note = button(dom, "Abrir nota.pdf");
      assert.ok(note);
      assert.equal(note.closest("a"), null);
      const external = [...dom.document.querySelectorAll("a")].find(anchor => anchor.getAttribute("href") === "https://example.com");
      assert.ok(external);
      assert.equal(external.querySelector("button"), null);

      const beforeOpen = String(dom.location);
      await act(async () => { button(dom, "Abrir cotizacion.pdf")!.click(); });
      assert.equal(String(dom.location), beforeOpen);
      const dialog = dom.document.querySelector("[role='dialog']");
      assert.match(dialog?.textContent || "", /cotizacion\.pdf/);
      assert.match(dialog?.textContent || "", /Descargar/);
    } finally {
      for (const release of pendingHeads) release();
      releaseDownload?.();
    }
  });
});

test("a session reconnecting keeps the download, another file or closing the card cancels it", async () => {
  const signals: AbortSignal[] = [];
  const releases: Array<() => void> = [];
  await withDom(async (_url, init) => {
    if (init?.method === "HEAD") return pdfHead();
    signals.push(init!.signal!);
    await new Promise<void>(resolve => { releases.push(resolve); });
    return new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf" } });
  }, async (dom, mount, unmount) => {
    try {
      const show = (props: { text?: string; token?: string }) => mount(createElement(AgentMarkdown, {
        text: "[Cotización](C:/Agencia/cotizacion.pdf)",
        workId: "trabajo",
        fileRevision: 1,
        ...props,
      }));
      await show({ token: "secreto" });
      await act(async () => { button(dom, "Descargar cotizacion.pdf")!.click(); });
      await show({ token: undefined });
      await show({ token: "otro" });
      assert.equal(signals[0].aborted, false);
      await show({ text: "[Otra](C:/Agencia/otra.pdf)", token: "otro" });
      assert.equal(signals[0].aborted, true);

      await act(async () => { button(dom, "Descargar otra.pdf")!.click(); });
      assert.equal(signals[1].aborted, false);
      await unmount();
      assert.equal(signals[1].aborted, true);
    } finally {
      for (const release of releases) release();
    }
  });
});

test("a file named by Codex in the root of the folder gets open and download", async () => {
  const references: string[] = [];
  await withDom(async (url, init) => {
    references.push(new URL(url, "http://127.0.0.1").searchParams.get("reference") || "");
    return init?.method === "HEAD" ? pdfHead() : new Response("%PDF-1.4");
  }, async (dom, mount) => {
    await mount(createElement(AgentMarkdown, {
      text: ':codex-file-citation{path="cotizacion.pdf"}\n\n【F:presupuesto.pdf†L1】',
      workId: "trabajo",
      token: "secreto",
      fileRevision: 1,
    }));
    for (const name of ["cotizacion.pdf", "presupuesto.pdf"]) {
      assert.ok(button(dom, `Abrir ${name}`), name);
      assert.ok(button(dom, `Descargar ${name}`), name);
      assert.ok(references.includes(name), name);
    }
  });
});

test("opening a referred file previews pdf and image, and tells Fer to download the rest", async () => {
  const requested: string[] = [];
  await withDom(async (url, init) => {
    requested.push(`${init?.method || "GET"} ${url}`);
    const name = new URL(url, "http://127.0.0.1").searchParams.get("reference") || "";
    const type = name.endsWith(".pdf") ? "application/pdf"
      : name.endsWith(".png") ? "image/png"
      : "application/octet-stream";
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-type": type } });
    const body = name.endsWith(".png") ? "png" : name.endsWith(".html") ? "<h1>Pieza</h1>" : "%PDF-1.4";
    return new Response(body, { status: 200, headers: { "content-type": type } });
  }, async (dom, mount) => {
    await mount(createElement(AgentMarkdown, {
      text: [
        ':codex-file-citation{path="salida/cotizacion.pdf"}',
        ':codex-file-citation{path="salida/foto.png"}',
        '::codex-inline-vis{file="salida/salida.html"}',
        ':codex-file-citation{path="salida/tabla.xlsx"}',
      ].join("\n\n"),
      workId: "trabajo",
      token: "secreto",
      fileRevision: 1,
    }));
    async function open(name: string) {
      const target = button(dom, `Abrir ${name}`);
      assert.ok(target, name);
      await act(async () => { target.click(); });
      await act(async () => { await Promise.resolve(); });
      return dom.document.querySelector("[role='dialog']");
    }
    async function close(dialog: Awaited<ReturnType<typeof open>>) {
      await act(async () => { (dialog?.querySelector("[aria-label='Cerrar vista previa']") as unknown as HTMLButtonElement).click(); });
    }
    const pdf = await open("cotizacion.pdf");
    assert.ok(pdf?.querySelector("iframe"));
    await close(pdf);
    const image = await open("foto.png");
    assert.ok(image?.querySelector("img"));
    await close(image);
    const html = await open("salida.html");
    assert.match(html?.textContent || "", /Descargalo para verlo/);
    assert.equal(html?.querySelector("img"), null);
    await close(html);
    const other = await open("tabla.xlsx");
    assert.match(other?.textContent || "", /Descargalo para verlo/);
    assert.equal(other?.querySelector("img"), null);
    assert.equal(requested.some(url => url.includes("preview=1")), false);
  });
});

test("an HTML template shows its picture in the preview", async () => {
  const requested: string[] = [];
  await withDom(async url => {
    requested.push(url);
    return url.includes("preview=1")
      ? new Response("png", { status: 200, headers: { "content-type": "image/png" } })
      : new Response("<h1>Modelo</h1>", { status: 200, headers: { "content-type": "text/html" } });
  }, async (dom, mount) => {
    const file = { id: "v1/modelo.html", name: "modelo.html", path: "modelo.html", mime: "", createdAt: "" };
    await mount(createElement(FilePreviewModal, {
      file,
      list: [file],
      token: "secreto",
      fileRevision: 1,
      sourceUrl: "/templates?id=a&version=v1&file=modelo.html",
      onSelect: () => {},
      onClose: () => {},
    }));
    await act(async () => { await Promise.resolve(); });
    const dialog = dom.document.querySelector("[role='dialog']");
    assert.ok(requested.includes("/templates?id=a&version=v1&file=modelo.html&preview=1"), requested.join("\n"));
    assert.ok(dialog?.querySelector("img"));
    assert.doesNotMatch(dialog?.textContent || "", /Descargalo para verlo/);
  });
});

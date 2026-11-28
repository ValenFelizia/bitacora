import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMarkdown } from "../../web/src/agent-markdown";

function render(text: string) {
  return renderToStaticMarkup(createElement(AgentMarkdown, { text, workId: "work" }));
}

test("assistant messages show the name for Codex file directives and legacy citations", () => {
  const html = render([
    'La cotización está en :codex-file-citation{path="C:/Agencia/Venta *Natal*/cotizacion.pdf" purpose="output"}.',
    'Revisé :codex-file-citation{path="C:\\Agencia\\privado.xlsx" purpose="source" artifact_kind="workbook" sheet="Precios"}.',
    '::codex-inline-vis{file="salida.html" threadId="example"}',
    '::codex-live-vis{path="C:/Agencia/tablero.html" mode="wide"}',
    '【F:docs/plan.md†L5-L8】',
    '\uE200visualize\uE202{"path":"C:/Agencia/resumen.html","type":"inline"}\uE201',
    ':codex-file-citation{path="C:/Agencia/incompleto',
  ].join("\n\n"));
  assert.match(html, /La cotización está en <span>cotizacion\.pdf<\/span>\./);
  for (const name of ["privado.xlsx", "salida.html", "tablero.html", "plan.md", "resumen.html"]) {
    assert.ok(html.includes(`<span>${name}</span>`), html);
  }
  assert.doesNotMatch(html, /codex-|Agencia|incompleto|<a |<button /);
});

test("local markdown links show only the file name and HTTP links remain external", () => {
  const html = render([
    "[**Abrir la cotización**](<C:/Agencia/cotización Natal.pdf>)",
    "[Abrir](C:\\Agencia\\otro.pdf)",
    "[Abrir](file:///C:/Agencia/cotizaci%C3%B3n%20Flor.pdf)",
    "[Abrir](salida/plan%23A.pdf#page=2)",
    "[Abrir](../fuera.pdf)",
    "[Abrir](salida/falta.pdf)",
    "[Sitio](https://example.test/archivo)",
    "[Inseguro](javascript:alert(1))",
  ].join("\n\n"));
  for (const name of ["cotización Natal.pdf", "otro.pdf", "cotización Flor.pdf", "plan#A.pdf", "fuera.pdf", "falta.pdf"]) {
    assert.ok(html.includes(`<span>${name}</span>`), html);
  }
  assert.match(html, /href="https:\/\/example\.test\/archivo" target="_blank" rel="noopener noreferrer">Sitio/);
  assert.doesNotMatch(html, /Agencia|file:\/\/|javascript:|<button /);
});

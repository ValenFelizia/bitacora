import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentMarkdown } from "../../web/src/agent-markdown";
import { localFileUrl, markdownFilePath } from "../../web/src/agent-markdown";
import { prepareAgentMarkdown } from "../../web/src/codex-file-markdown";

function render(text: string, props: { streaming?: boolean; token?: string; fileRevision?: number } = {}) {
  return renderToStaticMarkup(createElement(AgentMarkdown, { text, workId: "work", ...props }));
}

test("assistant messages show the file name for Codex directives and legacy citations", () => {
  const html = render([
    'La cotización está en :codex-file-citation{path="C:/Agencia/Venta *Natal*/cotizacion.pdf" purpose="output"}.',
    'Revisé :codex-file-citation{path="C:\\\\Agencia\\\\privado.xlsx" purpose="source" artifact_kind="workbook" sheet="Precios"}.',
    '::codex-inline-vis{file="salida.html" threadId="example"}',
    '::codex-live-vis{path="C:/Agencia/tablero.html" mode="wide"}',
    "【F:docs/plan.md†L5-L8】",
    '\uE200visualize\uE202{"path":"C:/Agencia/resumen.html","type":"inline"}\uE201',
    ':codex-file-citation{path="C:/Agencia/incompleto',
  ].join("\n\n"));
  assert.match(html, /La cotización está en <span>cotizacion\.pdf<\/span>\./);
  for (const name of ["privado.xlsx", "salida.html", "tablero.html", "plan.md", "resumen.html", "incompleto"]) {
    assert.ok(html.includes(`<span>${name}</span>`), html);
  }
  assert.doesNotMatch(html, /codex-|Agencia|<a |<button /);
});

test("a finished message keeps the text around a citation, including broken attributes and emphasis", () => {
  const html = render([
    'Mirá ::codex-inline-vis{file="salida.html"} acá.',
    ':codex-file-citation{path="cotizacion.pdf" purpose=} y el resto',
    ':codex-file-citation{path="C:/Agencia/Venta *Natal*/horario.pdf" !!!} sigue',
    ':codex-file-citation{path=\'nota.pdf\' purpose=\'output\'} y :codex-file-citation{path="otro.pdf"}',
    "La salida es a las 10:30.",
    "Usamos :codex para otra cosa.",
  ].join("\n\n"));
  assert.match(html, /Mirá <span>salida\.html<\/span> acá\./);
  assert.match(html, /<span>cotizacion\.pdf<\/span> y el resto/);
  assert.match(html, /<span>horario\.pdf<\/span> sigue/);
  assert.match(html, /<span>nota\.pdf<\/span> y <span>otro\.pdf<\/span>/);
  assert.match(html, /10:30/);
  assert.match(html, /Usamos :codex para otra cosa/);
  assert.doesNotMatch(html, /codex-file|codex-inline|Natal/);
});

test("streaming hides only a file prefix at the end of the message", () => {
  for (const partial of [":codex", ":codex-file-cit", "::codex-inl", "【F"]) {
    const html = render(`Listo ${partial}`, { streaming: true });
    assert.match(html, /Listo/);
    assert.doesNotMatch(html, /codex|【/, html);
  }
  const html = render('Ya está :codex-file-citation{path="C:/Agencia/cotizacion.pdf"} :codex-file-cit', { streaming: true });
  assert.match(html, /Ya está <span>cotizacion\.pdf<\/span>/);
  assert.doesNotMatch(html, /codex/);
  const kept = render("Listo :codex por ahora", { streaming: true });
  assert.match(kept, /Listo :codex por ahora/);
  const open = render('Ver :codex-file-citation{path="C:/a/b.pdf" mode="li', { streaming: true });
  assert.match(open, /Ver/);
  assert.doesNotMatch(open, /b\.pdf|mode=/);
  const paragraph = render("Listo\n\n【F\n\nSigue el párrafo.", { streaming: true });
  assert.match(paragraph, /Listo/);
  assert.match(paragraph, /Sigue el párrafo/);
});

test("windows paths keep a single backslash", () => {
  const html = render([
    String.raw`:codex-file-citation{path="C:\Users\Fer\cotizacion.pdf"}`,
    String.raw`:codex-file-citation{path="salida\cot.pdf"}`,
  ].join("\n\n"));
  assert.match(html, />cotizacion\.pdf</);
  assert.match(html, />cot\.pdf</);
  assert.doesNotMatch(html, /C:Users|salidacot/);
});

test("an escaped directive stays as text", () => {
  const html = render(String.raw`Texto \:codex-file-citation{path="a.pdf"} sigue`);
  assert.match(html, /:codex-file-citation\{path=&quot;a\.pdf&quot;\}/);
  assert.doesNotMatch(html, />a\.pdf</);
  assert.doesNotMatch(html, /\\/);
});

test("indented code and an image alt do not show an internal marker", () => {
  const html = render([
    '    :codex-file-citation{path="ind.pdf"}',
    "",
    '![:codex-file-citation{path="ind.pdf"}](x.png)',
  ].join("\n"));
  assert.match(html, /<code>:codex-file-citation\{path=&quot;ind\.pdf&quot;\}/);
  assert.match(html, /alt="ind\.pdf"/);
  assert.doesNotMatch(html, /5b30|\uE000|\uE001/);
});

test("a broken directive on an earlier line does not hide what already arrived", () => {
  const html = render(':codex-file-citation{path="a.pdf"\n\nPárrafo siguiente que ya llegó.', { streaming: true });
  assert.match(html, /Párrafo siguiente que ya llegó\./);
  assert.match(html, />a\.pdf</);
  assert.doesNotMatch(html, /codex-/);
});

test("a broken directive keeps the agent text and never takes another directive's brace or mode", () => {
  const prepared = prepareAgentMarkdown(':codex-file-citation{path="a.pdf" texto del agente :codex-live-vis{path="b.html" mode="live"}');
  assert.deepEqual(prepared.marks.map(mark => [mark.path, mark.live]), [["a.pdf", false], ["b.html", true]]);
  assert.equal(prepared.text, "\uE0000\uE001 texto del agente \uE0001\uE001");
  const html = render(':codex-file-citation{path="a.pdf" texto del agente :codex-file-citation{path="b.pdf"}');
  assert.match(html, /<span>a\.pdf<\/span> texto del agente <span>b\.pdf<\/span>/);
  const unclosed = render(':codex-file-citation{path="a.pdf" sin cerrar y sigue el texto\n\nOtro párrafo');
  assert.match(unclosed, /<span>a\.pdf<\/span> sin cerrar y sigue el texto/);
  assert.match(unclosed, /Otro párrafo/);
});

test("a container directive does not leave a colon behind", () => {
  const html = render(':::codex-file-citation{path="a.pdf"}');
  assert.match(html, /<p><span>a\.pdf<\/span><\/p>/);
});

test("code decided by the markdown reader stays literal with CRLF, tabs and backtick runs", () => {
  const html = render([
    "```\r\n:codex-file-citation{path=\"crlf.pdf\"}\r\n```",
    "\t:codex-file-citation{path=\"tab.pdf\"}",
    "````\n```\n:codex-file-citation{path=\"anidado.pdf\"}\n```\n````",
    "`` a ``` :codex-file-citation{path=\"largo.pdf\"} ``",
    "Fuera `a`` :codex-file-citation{path=\"fuera.pdf\"}",
    "~~~\n:codex-file-citation{path=\"tilde.pdf\"}",
  ].join("\r\n\r\n"));
  for (const name of ["crlf.pdf", "tab.pdf", "anidado.pdf", "largo.pdf", "tilde.pdf"]) {
    assert.ok(html.includes(`path=&quot;${name}&quot;`), name);
    assert.ok(!html.includes(`<span>${name}</span>`), name);
  }
  assert.match(html, /<span>fuera\.pdf<\/span>/);
});

test("windows paths with backslashes show the file name in directives and links", () => {
  const html = render([
    String.raw`:codex-file-citation{path="salida\sub\cot.pdf"}`,
    String.raw`[Abrir](salida\nota.pdf)`,
    String.raw`[Abrir](.\plan.pdf)`,
  ].join("\n\n"));
  for (const name of ["cot.pdf", "nota.pdf", "plan.pdf"]) assert.ok(html.includes(`>${name}<`), html);
});

test("a markdown link is a file only when it looks like one", () => {
  for (const path of [
    "natal.br/cotizacion.pdf",
    "C:/Agencia/a.pdf",
    "./cotizacion.pdf",
    "../cotizacion.pdf",
    String.raw`salida\cotizacion.pdf`,
    "salida/plan.pdf",
  ]) assert.equal(markdownFilePath(path), path, path);
  for (const path of [
    "aeromexico.mx/vuelos",
    "//agencia.com/ofertas",
    String.raw`\\servidor\recurso\a.pdf`,
    "www.agencia.com/folleto.pdf",
    "cotizacion.pdf",
    "mailto:fer@agencia.com",
  ]) assert.equal(markdownFilePath(path), undefined, path);
});

test("directives inside code stay as text and a container marker does not swallow the rest", () => {
  const html = render([
    "```",
    ':codex-file-citation{path="secreto.pdf"}',
    "```",
    "En línea `:codex-file-citation{path=\"otro.pdf\"}` y sigue.",
    "Antes",
    "",
    ":::",
    "",
    "## Después",
    "",
    "Texto",
  ].join("\n"));
  assert.match(html, /<code>:codex-file-citation\{path=&quot;secreto\.pdf&quot;\}/);
  assert.match(html, /<code>:codex-file-citation\{path=&quot;otro\.pdf&quot;\}<\/code> y sigue\./);
  assert.match(html, /Antes/);
  assert.match(html, /<h2>Después<\/h2>/);
  assert.match(html, /Texto/);
  assert.doesNotMatch(html, /<button|secreto\.pdf<\/span>|otro\.pdf<\/span>/);
});

test("local links keep the written text and add the file name; web addresses stay text", () => {
  const html = render([
    "[**Abrir o descargar la cotización de Natal para Flor**](<C:/Agencia/cotización Natal.pdf>)",
    "[Abrir](C:\\\\Agencia\\\\otro.pdf)",
    "[Abrir](file:///C:/Agencia/cotizaci%C3%B3n%20Flor.pdf)",
    "[Abrir](salida/plan%23A.pdf#page=2)",
    "[Abrir](../fuera.pdf)",
    "[Abrir](salida/falta.pdf)",
    "[Sitio](https://example.test/archivo)",
    "[Inseguro](javascript:alert(1))",
    "[web](www.agencia.com)",
    "[web](www.agencia.com/precios)",
    "[sitio](agencia.com/ofertas)",
    "[En el servidor](file://servidor/compartido/remoto.pdf)",
    "[Codificado](file:///C%3A/Agencia/cotizacion.pdf)",
    "[Barras](file:///C:\\Agencia\\cotizacion.pdf)",
  ].join("\n\n"));
  assert.match(html, /Abrir o descargar la cotización de Natal para Flor/);
  assert.match(html, /cotización Natal\.pdf/);
  for (const name of ["otro.pdf", "cotización Flor.pdf", "plan#A.pdf", "fuera.pdf", "falta.pdf", "cotizacion.pdf"]) {
    assert.ok(html.includes(`>${name}<`), html);
  }
  assert.match(html, /href="https:\/\/example\.test\/archivo" target="_blank" rel="noopener noreferrer">Sitio/);
  assert.match(html, />Inseguro</);
  assert.match(html, />web</);
  assert.match(html, />sitio</);
  assert.doesNotMatch(html, />precios<|>ofertas</);
  assert.match(html, />En el servidor</);
  assert.doesNotMatch(html, /www\.agencia\.com|remoto\.pdf|>servidor<|>Agencia|file:\/\/|javascript:|<button /);
});

test("a citation inside a link keeps both texts and other directives stay literal", () => {
  const html = render([
    '[Ver :codex-file-citation{path="a.pdf"}](https://example.com)',
    "[Horario :tarde](https://example.com/turno)",
  ].join("\n\n"));
  assert.match(html, /<a href="https:\/\/example\.com"[^>]*>Ver <\/a><span>a\.pdf<\/span>/);
  assert.doesNotMatch(html, /<a[^>]*>[^<]*<span>a\.pdf<\/span><\/a>/);
  assert.match(html, />Horario :tarde<\/a>/);
  assert.doesNotMatch(html, /codex-/);
});

test("file URLs are decoded before the drive slash is removed, and a remote host is not a file", () => {
  assert.equal(localFileUrl("file:///C%3A/Agencia/cotizacion.pdf"), "C:/Agencia/cotizacion.pdf");
  assert.equal(localFileUrl("file:///C:\\Agencia\\cotizacion.pdf"), "C:\\Agencia\\cotizacion.pdf");
  assert.equal(localFileUrl("file://localhost/C%3A/Agencia/cotizacion.pdf"), "C:/Agencia/cotizacion.pdf");
  assert.equal(localFileUrl("file://servidor/Agencia/cotizacion.pdf"), undefined);
  assert.equal(localFileUrl("file://servidor/"), undefined);
  assert.equal(markdownFilePath("www.agencia.com"), undefined);
  assert.equal(markdownFilePath("www.agencia.com/precios"), undefined);
  assert.equal(markdownFilePath("agencia.com/ofertas"), undefined);
  assert.equal(markdownFilePath("salida/plan.pdf"), "salida/plan.pdf");
  assert.equal(markdownFilePath("javascript:alert(1)"), undefined);
  assert.equal(markdownFilePath("salida/plan%23A.pdf"), "salida/plan#A.pdf");
  assert.equal(markdownFilePath("C:/Agencia/cotizacion.pdf"), "C:/Agencia/cotizacion.pdf");
});

test("markdown escapes from the agent keep their literal meaning", () => {
  const html = render([
    String.raw`Precio \*final\* sin cursiva`,
    String.raw`2025\. Fue un buen año`,
    String.raw`\# no es título`,
    String.raw`Natal \_Ponta Negra\_`,
  ].join("\n\n"));
  assert.match(html, /Precio \*final\* sin cursiva/);
  assert.match(html, /2025\. Fue un buen año/);
  assert.match(html, /# no es título/);
  assert.match(html, /Natal _Ponta Negra_/);
  assert.doesNotMatch(html, /<em>|<ol|<h1/);
});

test("folders with a dot in the name are still files, known web addresses are not", () => {
  assert.equal(markdownFilePath("cliente.perez/itinerario.pdf"), "cliente.perez/itinerario.pdf");
  assert.equal(markdownFilePath("Natal.Brasil/cot.pdf"), "Natal.Brasil/cot.pdf");
  assert.equal(markdownFilePath("agencia.com.ar/precios"), undefined);
});

test("agent tables keep pipes, file names and code, and skip the other GitHub extras", () => {
  const html = render([
    "www.agencia.com y https://example.test/suelto siguen como texto.",
    "",
    "~~tachado~~",
    "",
    "- [ ] sin casilla",
    "",
    "| Hotel | Nota | Tarifa |",
    "| --- | --- | ---: |",
    String.raw`| Sol | 10 \| 20 | USD 180 |`,
    '| Río | `:codex-file-citation{path="oculto.pdf"}` | :codex-file-citation{path="C:/Agencia/cotizacion.pdf"} |',
    '| Corte | `a|b :codex-file-citation{path="partido.pdf"}` | sigue |',
  ].join("\n"));
  assert.match(html, /<table>/);
  assert.match(html, /<th[^>]*scope="col"[^>]*>Hotel<\/th>/);
  assert.match(html, /<th[^>]*style="text-align:right"[^>]*>Tarifa<\/th>/);
  assert.match(html, /<td>10 \| 20<\/td>/);
  assert.match(html, /<td style="text-align:right">USD 180<\/td>/);
  assert.match(html, /<td style="text-align:right"><span>cotizacion\.pdf<\/span><\/td>/);
  assert.match(html, /<code>:codex-file-citation\{path=&quot;oculto\.pdf&quot;\}<\/code>/);
  assert.match(html, /<span>partido\.pdf<\/span>/);
  assert.match(html, /class="table-scroll"/);
  assert.match(html, /aria-label="Tabla"/);
  assert.doesNotMatch(html, /<span>oculto\.pdf<\/span>|codex-file-citation\{path=&quot;partido|codex-file-citation\{path=&quot;C:|<del|checkbox|href="http:\/\/www\.agencia\.com"|href="https:\/\/example\.test\/suelto"/);
  assert.match(html, /~~tachado~~/);
  assert.match(html, /sin casilla/);
});

test("private marker characters written by the agent never become a file card", () => {
  const html = render('Antes :codex-file-citation{path="a.pdf"} y 0 después');
  assert.equal((html.match(/a\.pdf/g) ?? []).length, 1, html);
});

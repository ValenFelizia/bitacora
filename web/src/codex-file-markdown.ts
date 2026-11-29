import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { Nodes, Parent, Root, RootContent, Text } from "mdast";
import { gfmTable } from "micromark-extension-gfm-table";
import type { Plugin } from "unified";

const names = ["codex-file-citation", "codex-inline-vis", "codex-live-vis"];
const name = names.join("|");
const directive = new RegExp(`:{1,3}(?:${name})\\{([^{}\\r\\n]*)\\}`, "y");
const brokenDirective = new RegExp(
  `:{1,3}(?:${name})\\{[^{}\\r\\n]*?\\b(?:path|file)\\s*=\\s*(?:"([^"\\r\\n]*)(?:"|$)|'([^'\\r\\n]*)(?:'|$))(?:\\s+[\\w-]+\\s*=\\s*(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'))*`,
  "y",
);
const attribute = /([A-Za-z_][\w-]*)\s*=\s*(?:"((?:\\["\\]|[^"])*)"|'((?:\\['\\]|[^'])*)'|([^\s"']+))/g;
const legacyCitation = /【(F:[^†】\r\n]+|(?:[A-Za-z]:[\\/]|\/)[^†】\r\n]+)†L\d+(?:-L\d+)?】/y;
const legacyVisual = /\uE200visualize\uE202([^\uE201]*)\uE201/y;
const unfinishedDirective = /:{1,3}([\w-]*)(\{[^{}]*)?$/y;
const unfinishedLegacy = /(?:【(?:F|[A-Za-z]:[\\/]|\/)[^】]*|\uE200visualize(?:\uE202[^\uE201]*)?)$/y;
const markerPattern = /\uE000(\d+)\uE001/g;
const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const literalNodes = new Set(["code", "inlineCode", "html"]);

type FileMark = { path: string; live: boolean };
type Hit = FileMark & { end: number };

function sticky(pattern: RegExp, source: string, index: number) {
  pattern.lastIndex = index;
  return pattern.exec(source);
}

function gfmTableOptions() {
  return {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  };
}

export const remarkGfmTable: Plugin = function () {
  const data = this.data() as {
    micromarkExtensions?: ReturnType<typeof gfmTableOptions>["extensions"];
    fromMarkdownExtensions?: ReturnType<typeof gfmTableOptions>["mdastExtensions"];
  };
  const options = gfmTableOptions();
  (data.micromarkExtensions ??= []).push(...options.extensions);
  (data.fromMarkdownExtensions ??= []).push(...options.mdastExtensions);
};

function literalRanges(source: string) {
  const ranges: Array<[number, number]> = [];
  const visit = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (literalNodes.has(node.type) && start !== undefined && end !== undefined) {
      ranges.push([start, end]);
      return;
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(source, gfmTableOptions()));
  return ranges;
}

function unfinished(source: string, index: number) {
  const partial = sticky(unfinishedDirective, source, index);
  if (partial) {
    const [, written, brace] = partial;
    return brace === undefined
      ? written.startsWith("codex") && names.some(entry => entry.startsWith(written))
      : names.includes(written);
  }
  return !!sticky(unfinishedLegacy, source, index);
}

function visualizationPath(value: string) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && "path" in parsed && typeof parsed.path === "string") return parsed.path;
  } catch {
    return;
  }
  return "";
}

function fileAt(source: string, index: number): Hit | undefined {
  const citation = sticky(legacyCitation, source, index);
  if (citation) return { end: index + citation[0].length, path: citation[1].replace(/^F:/i, "").trim(), live: false };
  const visual = sticky(legacyVisual, source, index);
  if (visual) {
    const path = visualizationPath(visual[1]);
    return path === undefined ? undefined : { end: index + visual[0].length, path, live: false };
  }
  const complete = sticky(directive, source, index);
  if (complete) {
    const attrs: Record<string, string> = {};
    for (const [, key, double, single, bare] of complete[1].matchAll(attribute)) {
      attrs[key] = (double ?? single)?.replace(/\\(["'\\])/g, "$1") ?? bare;
    }
    const path = (attrs.path ?? attrs.file)?.trim();
    return path ? { end: index + complete[0].length, path, live: attrs.mode === "live" } : undefined;
  }
  const broken = sticky(brokenDirective, source, index);
  const path = (broken?.[1] ?? broken?.[2])?.trim();
  if (!broken || !path) return;
  return { end: index + broken[0].length, path, live: /\bmode\s*=\s*["']live["']/.test(broken[0]) };
}

export function prepareAgentMarkdown(text: string, streaming = false) {
  const source = text.replace(/[\uE000\uE001]/g, "");
  const literal = literalRanges(source);
  const lastLine = Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r")) + 1;
  const marks: FileMark[] = [];
  let result = "";
  let index = 0;
  let next = 0;
  while (index < source.length) {
    while (next < literal.length && literal[next][1] <= index) next += 1;
    const [literalStart, literalEnd] = literal[next] ?? [source.length, source.length];
    if (literalStart <= index) {
      result += source.slice(index, literalEnd);
      index = literalEnd;
      continue;
    }
    const char = source[index];
    if (char === "\\" && punctuation.test(source[index + 1] ?? "")) {
      result += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === ":" || char === "【" || char === "\uE200") {
      if (streaming && index >= lastLine && unfinished(source, index)) break;
      const hit = fileAt(source, index);
      if (hit && hit.end <= literalStart) {
        marks.push({ path: hit.path, live: hit.live });
        result += `\uE000${marks.length - 1}\uE001`;
        index = hit.end;
        continue;
      }
    }
    result += char;
    index += 1;
  }
  return { text: result, marks };
}

function reference(path: string, live: boolean): Text {
  return {
    type: "text",
    value: "",
    data: {
      hName: "span",
      hProperties: live ? { dataFilePath: path, dataFileLive: "true" } : { dataFilePath: path },
    },
  };
}

function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || "Archivo";
}

function isReference(node: RootContent) {
  return node.type === "text" && (node.data as { hName?: string } | undefined)?.hName === "span";
}

function splitMarkers(value: string, marks: FileMark[]): RootContent[] {
  const nodes: RootContent[] = [];
  let last = 0;
  for (const match of value.matchAll(markerPattern)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push({ type: "text", value: value.slice(last, start) });
    const mark = marks[Number(match[1])];
    nodes.push(mark ? reference(mark.path, mark.live) : { type: "text", value: match[0] });
    last = start + match[0].length;
  }
  if (last < value.length) nodes.push({ type: "text", value: value.slice(last) });
  return nodes;
}

function takeReferences(node: Parent): RootContent[] {
  const lifted: RootContent[] = [];
  const kept: RootContent[] = [];
  for (const item of node.children) {
    if (isReference(item)) {
      lifted.push(item);
      continue;
    }
    if ("children" in item) lifted.push(...takeReferences(item as Parent));
    kept.push(item);
  }
  node.children = kept;
  return lifted;
}

function expand(node: Parent, marks: FileMark[]) {
  const children: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === "text") {
      children.push(...splitMarkers(child.value, marks));
      continue;
    }
    if (child.type === "image" && child.alt) {
      child.alt = child.alt.replace(markerPattern, (whole, at) => {
        const mark = marks[Number(at)];
        return mark ? fileName(mark.path) : whole;
      });
    }
    if ("children" in child) expand(child as Parent, marks);
    children.push(child);
    if (child.type === "link") children.push(...takeReferences(child));
  }
  node.children = children;
}

export function codexFileMarkdown(marks: FileMark[]) {
  return () => (tree: Root) => {
    expand(tree, marks);
  };
}

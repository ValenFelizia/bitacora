import type { Parent, Root, RootContent, Text } from "mdast";

const directiveNames = ["codex-file-citation", "codex-inline-vis", "codex-live-vis"];
const legacyCitation = /^【(F:[^†】\n]+|(?:[A-Za-z]:[\\/]|\/)[^†】\n]+)†L\d+(?:-L\d+)?】/;
const legacyVisual = /^\uE200visualize\uE202([^\uE201]*)\uE201/;
const markerPattern = /\uE000(\d+)\uE001/g;
const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

type ScanHit = { end: number; path?: string; live?: boolean; hide?: boolean };
type FileMark = { path: string; live: boolean; raw: string };

function isCodexPrefix(name: string) {
  return name.startsWith("codex") && directiveNames.some(entry => entry.startsWith(name));
}

function lineStart(source: string, index: number) {
  return index === 0 || source[index - 1] === "\n";
}

function codeEnd(source: string, index: number) {
  if (lineStart(source, index)) {
    const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*\n/.exec(source.slice(index));
    if (fence) {
      const tick = fence[2][0];
      const restStart = index + fence[0].length;
      const close = new RegExp(`^ {0,3}${tick}{${fence[2].length},}[ \\t]*$`, "m");
      const found = close.exec(source.slice(restStart));
      if (!found) return source.length;
      let end = restStart + found.index + found[0].length;
      if (source[end] === "\n") end += 1;
      return end;
    }
    if (/^ {0,3}`{3,}/.test(source.slice(index)) && !source.slice(index).includes("\n")) return source.length;
  }
  if (source[index] !== "`") return;
  const ticks = /^`+/.exec(source.slice(index));
  if (!ticks || (ticks[0].length >= 3 && lineStart(source, index))) return;
  const end = source.indexOf(ticks[0], index + ticks[0].length);
  if (end === -1) return;
  return end + ticks[0].length;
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

function legacyAt(source: string, index: number, streaming: boolean): ScanHit | undefined {
  if (!source.startsWith("【", index) && !source.startsWith("\uE200", index)) return;
  const rest = source.slice(index);
  const citation = legacyCitation.exec(rest);
  if (citation) {
    return { end: index + citation[0].length, path: citation[1].replace(/^F:/i, "").trim() };
  }
  const visual = legacyVisual.exec(rest);
  if (visual) {
    const path = visualizationPath(visual[1]);
    if (path === undefined) return;
    return { end: index + visual[0].length, path };
  }
  if (!streaming) return;
  if (/^【F[^】\n]*$/.test(rest) || /^【(?:[A-Za-z]:[\\/]|\/)[^】\n]*$/.test(rest) || /^\uE200visualize(?:\uE202[^\uE201\n]*)?$/.test(rest)) {
    return { end: source.length, hide: true };
  }
}

function parseAttributes(source: string, open: number) {
  const limit = source.indexOf("\n", open);
  const lineEnd = limit === -1 ? source.length : limit;
  let index = open + 1;
  const attrs: Record<string, string> = {};
  while (index < lineEnd) {
    while (source[index] === " " || source[index] === "\t") index += 1;
    if (source[index] === "}") return { attrs, end: index + 1 };
    const key = /^[A-Za-z_][\w-]*/.exec(source.slice(index));
    if (!key) return;
    index += key[0].length;
    while (source[index] === " " || source[index] === "\t") index += 1;
    if (source[index] !== "=") {
      attrs[key[0]] = "";
      continue;
    }
    index += 1;
    while (source[index] === " " || source[index] === "\t") index += 1;
    const quote = source[index];
    if (quote === "\"" || quote === "'") {
      index += 1;
      let value = "";
      let closed = false;
      while (index < lineEnd) {
        if (source[index] === "\\" && index + 1 < lineEnd && (source[index + 1] === quote || source[index + 1] === "\\")) {
          value += source[index + 1];
          index += 2;
          continue;
        }
        if (source[index] === quote) {
          closed = true;
          index += 1;
          break;
        }
        value += source[index];
        index += 1;
      }
      if (!closed) return;
      attrs[key[0]] = value;
      continue;
    }
    const unquoted = /^[^\s}"']*/.exec(source.slice(index));
    attrs[key[0]] = unquoted?.[0] ?? "";
    index += unquoted?.[0].length ?? 0;
  }
}

function salvage(source: string, brace: number, streaming: boolean): ScanHit | undefined {
  const lineBreak = source.indexOf("\n", brace);
  const lineEnd = lineBreak === -1 ? source.length : lineBreak;
  const region = source.slice(brace, lineEnd);
  if (streaming && !region.includes("}")) return { end: source.length, hide: true };
  const quoted = /(?:^|[\s{])(?:path|file)\s*=\s*("([^"]*)"|'([^']*)')/i.exec(region);
  if (quoted) {
    const path = (quoted[2] ?? quoted[3] ?? "").trim();
    if (!path) return;
    let end = brace + quoted.index + quoted[0].length;
    const close = source.indexOf("}", end);
    if (close !== -1 && close < lineEnd) end = close + 1;
    return { end, path, live: /\bmode\s*=\s*(?:"live"|'live'|live)\b/.test(region) };
  }
  const opened = /(?:^|[\s{])(?:path|file)\s*=\s*(["'])/i.exec(region);
  if (opened && lineBreak === -1) {
    const path = region.slice(opened.index + opened[0].length).trim();
    if (streaming) return { end: source.length, hide: true };
    if (path) return { end: source.length, path };
  }
  if (streaming && lineBreak === -1) return { end: source.length, hide: true };
}

function directiveAt(source: string, index: number, streaming: boolean): ScanHit | undefined {
  if (source[index] !== ":" || source.startsWith(":::", index)) return;
  const colons = source[index + 1] === ":" ? 2 : 1;
  const nameMatch = /^[A-Za-z][\w-]*/.exec(source.slice(index + colons));
  const name = nameMatch?.[0] ?? "";
  let cursor = index + colons + name.length;
  while (source[cursor] === " " || source[cursor] === "\t") cursor += 1;
  if (!directiveNames.includes(name)) {
    const tail = source.slice(index);
    const partial = cursor === source.length || (source[cursor] === "{" && !tail.includes("}"));
    if (streaming && partial && isCodexPrefix(name) && !tail.includes("\n")) return { end: source.length, hide: true };
    return;
  }
  if (source[cursor] !== "{") {
    if (streaming && cursor === source.length) return { end: source.length, hide: true };
    return;
  }
  const parsed = parseAttributes(source, cursor);
  if (parsed) {
    const path = (parsed.attrs.path ?? parsed.attrs.file)?.trim();
    if (!path) return;
    return { end: parsed.end, path, live: parsed.attrs.mode === "live" };
  }
  return salvage(source, cursor, streaming);
}

export function prepareAgentMarkdown(text: string, streaming = false) {
  const source = text.replace(/[]/g, "");
  const marks: FileMark[] = [];
  let result = "";
  let index = 0;
  while (index < source.length) {
    const skipCode = codeEnd(source, index);
    if (skipCode !== undefined) {
      result += source.slice(index, skipCode);
      index = skipCode;
      continue;
    }
    if (source[index] === "\\" && punctuation.test(source[index + 1] ?? "")) {
      result += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    const legacy = legacyAt(source, index, streaming);
    const directive = legacy ? undefined : directiveAt(source, index, streaming);
    const hit = legacy ?? directive;
    if (hit?.hide) break;
    if (hit?.path !== undefined) {
      marks.push({ path: hit.path, live: !!hit.live, raw: source.slice(index, hit.end) });
      result += `\uE000${marks.length - 1}\uE001`;
      index = hit.end;
      continue;
    }
    result += source[index];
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

function applyMark(value: string, marks: FileMark[], mode: "raw" | "name") {
  return value.replace(markerPattern, (whole, index) => {
    const mark = marks[Number(index)];
    if (!mark) return whole;
    return mode === "raw" ? mark.raw : fileName(mark.path);
  });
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
  return nodes.length ? nodes : [{ type: "text", value }];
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
    if (child.type === "inlineCode" || child.type === "code") {
      child.value = applyMark(child.value, marks, "raw");
      children.push(child);
      continue;
    }
    if (child.type === "image") {
      if (child.alt) child.alt = applyMark(child.alt, marks, "name");
      children.push(child);
      continue;
    }
    if ("children" in child) expand(child as Parent, marks);
    if (child.type === "link") {
      children.push(child, ...takeReferences(child));
      continue;
    }
    children.push(child);
  }
  node.children = children;
}

export function codexFileMarkdown(marks: FileMark[]) {
  return () => (tree: Root) => {
    expand(tree, marks);
  };
}

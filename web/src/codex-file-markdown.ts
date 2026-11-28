import type { Parent, Root, RootContent, Text } from "mdast";

const directiveNames = ["codex-file-citation", "codex-inline-vis", "codex-live-vis"];
const legacyCitation = /^【(F:[^†】\n]+|(?:[A-Za-z]:[\\/]|\/)[^†】\n]+)†L\d+(?:-L\d+)?】/;
const legacyVisual = /^\uE200visualize\uE202([^\uE201]*)\uE201/;
const markerPattern = /\uE000([0-9a-f]+)\uE001/g;

type ScanHit = { end: number; path?: string; live?: boolean; hide?: boolean };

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
  if (/^【F[^】]*$/.test(rest) || /^【(?:[A-Za-z]:[\\/]|\/)[^】]*$/.test(rest) || /^\uE200visualize(?:\uE202[^\uE201]*)?$/.test(rest)) {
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
        if (source[index] === "\\" && index + 1 < lineEnd) {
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
  const recovered = salvage(source, cursor, streaming);
  if (!recovered) return;
  return { ...recovered, end: recovered.end };
}

function marker(path: string, live: boolean) {
  const bytes = new TextEncoder().encode(JSON.stringify([live ? 1 : 0, path]));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `\uE000${hex}\uE001`;
}

function readMarker(hex: string) {
  if (!hex || hex.length % 2) return;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    const value = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    if (Number.isNaN(value)) return;
    bytes[index] = value;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(parsed) || typeof parsed[1] !== "string") return;
    return { live: parsed[0] === 1, path: parsed[1] };
  } catch {
    return;
  }
}

export function prepareAgentMarkdown(source: string, streaming = false) {
  let result = "";
  let index = 0;
  while (index < source.length) {
    const skipCode = codeEnd(source, index);
    if (skipCode !== undefined) {
      result += source.slice(index, skipCode);
      index = skipCode;
      continue;
    }
    const legacy = legacyAt(source, index, streaming);
    const directive = legacy ? undefined : directiveAt(source, index, streaming);
    const hit = legacy ?? directive;
    if (hit?.hide) break;
    if (hit?.path !== undefined) {
      result += marker(hit.path, !!hit.live);
      index = hit.end;
      continue;
    }
    result += source[index];
    index += 1;
  }
  return result;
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

function splitMarkers(value: string): RootContent[] {
  const nodes: RootContent[] = [];
  let last = 0;
  for (const match of value.matchAll(markerPattern)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push({ type: "text", value: value.slice(last, start) });
    const decoded = readMarker(match[1]);
    nodes.push(decoded ? reference(decoded.path, decoded.live) : { type: "text", value: match[0] });
    last = start + match[0].length;
  }
  if (last < value.length) nodes.push({ type: "text", value: value.slice(last) });
  return nodes.length ? nodes : [{ type: "text", value }];
}

function expand(node: Parent) {
  const children: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === "text") {
      children.push(...splitMarkers(child.value));
      continue;
    }
    if ("children" in child) expand(child as Parent);
    children.push(child);
  }
  node.children = children;
}

export function codexFileMarkdown() {
  return (tree: Root) => {
    expand(tree);
  };
}

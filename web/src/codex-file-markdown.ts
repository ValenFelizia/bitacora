import type { Root, RootContent, Text } from "mdast";

const directives = new Set(["codex-file-citation", "codex-inline-vis", "codex-live-vis"]);
const legacyReference = /【(F:[^†】\n]+|(?:[a-z]:[\\/]|\/)[^†】\n]+)†L\d+(?:-L\d+)?】|\uE200visualize\uE202([^\uE201]+)\uE201/gi;
const unfinishedDirective = /:{1,2}codex-(?:file-citation|inline-vis|live-vis)(?![\w-])(?:\{[^\n]*)?/g;
const unfinishedLegacy = /(?:【(?:F:|[a-z]:[\\/]|\/)[^】\n]*|\uE200visualize\uE202[^\uE201\n]*)$/gim;

function visualizationPath(value: string) {
  if (!value.startsWith("{")) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && "path" in parsed && typeof parsed.path === "string") return parsed.path;
  } catch { /* A truncated visualization has no file target. */ }
  return "";
}

function reference(path: string, live = false): Text {
  return {
    type: "text",
    value: "",
    data: { hName: "span", hProperties: { dataFilePath: path, dataFileLive: live } },
  };
}

export function codexFileMarkdown() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    function rewriteText(text: string) {
      const result: Text[] = [];
      const value = text.replace(unfinishedDirective, "").replace(unfinishedLegacy, "");
      let offset = 0;
      for (const match of value.matchAll(legacyReference)) {
        if (offset < match.index) result.push({ type: "text", value: value.slice(offset, match.index) });
        const path = match[1] ? match[1].replace(/^F:/i, "").trim() : visualizationPath(match[2]);
        result.push(reference(path));
        offset = match.index + match[0].length;
      }
      if (offset < value.length) result.push({ type: "text", value: value.slice(offset) });
      return result;
    }
    function rewriteChildren(children: RootContent[]) {
      const result: RootContent[] = [];
      let value = "";
      for (const child of children.map(rewrite)) {
        if (child.type === "text" && !child.data) value += child.value;
        else {
          result.push(...rewriteText(value), child);
          value = "";
        }
      }
      result.push(...rewriteText(value));
      return result;
    }
    function rewrite(node: RootContent): RootContent {
      if (node.type === "textDirective" || node.type === "leafDirective" || node.type === "containerDirective") {
        const value = source.slice(node.position?.start.offset, node.position?.end.offset);
        const path = node.attributes?.path ?? node.attributes?.file;
        const text: Text = directives.has(node.name) && typeof path === "string"
          ? reference(path.trim(), node.attributes?.mode === "live")
          : { type: "text", value };
        return node.type === "textDirective" ? text : { type: "paragraph", children: text.data ? [text] : rewriteText(value) };
      }
      if ("children" in node && node.type !== "link" && node.type !== "linkReference") {
        // Rewriting preserves each child's block or phrasing category.
        Object.assign(node, { children: rewriteChildren(node.children) });
      }
      return node;
    }
    tree.children = rewriteChildren(tree.children);
  };
}

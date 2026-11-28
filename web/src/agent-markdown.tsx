import { useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkDirective from "remark-directive";
import { codexFileMarkdown } from "./codex-file-markdown";
import { ReferencedFileCard } from "./files";

const externalLink = /^https?:\/\//i;
const scheme = /^[a-z][a-z\d+.-]*:/i;
const drive = /^[a-z]:[\\/]/i;

function decodePath(path: string) {
  try { return decodeURIComponent(path); }
  catch { return path; }
}

function fileUrlPath(value: string) {
  const path = value.replace(/^file:\/\/(?:localhost(?=\/)|(?=\/))/i, "")
    .split(/[?#]/, 1)[0].replace(/^\/(?=[a-z]:\/)/i, "");
  return decodePath(path);
}

function markdownFilePath(url: string) {
  if (/^file:\/\//i.test(url)) return fileUrlPath(url);
  if (!url || url.startsWith("#")) return;
  const path = decodePath(url.split(/[?#]/, 1)[0]);
  if (drive.test(path) || !scheme.test(path)) return path;
}

export function AgentMarkdown({
  text,
  workId,
  token,
  fileRevision,
  streaming,
}: {
  text: string;
  workId: string;
  token?: string;
  fileRevision?: number;
  streaming?: boolean;
}) {
  const components = useMemo<Components>(() => {
    function file(path: string, local = true) {
      const name = path.split(/[\\/]/).filter(Boolean).at(-1) || "Archivo";
      const url = local && path && !streaming
        ? `/files?${new URLSearchParams({ work: workId, reference: path })}`
        : undefined;
      return <ReferencedFileCard name={name} url={url} token={token} />;
    }

    return {
      a: ({ node: _, href = "", children, ...props }) => {
        if (externalLink.test(href)) {
          return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        }
        const path = markdownFilePath(href);
        return path === undefined ? <span>{children}</span> : file(path);
      },
      span: ({ node, children, ...props }) => {
        const path = node?.properties.dataFilePath;
        if (typeof path !== "string") return <span {...props}>{children}</span>;
        const live = !!node?.properties.dataFileLive;
        if (/^file:\/\//i.test(path)) return file(fileUrlPath(path), !live);
        return file(path, !live && (drive.test(path) || !scheme.test(path)));
      },
    };
  }, [fileRevision, streaming, token, workId]);

  return (
    <div className="markdown [overflow-wrap:anywhere]">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkDirective, codexFileMarkdown]}
        urlTransform={(url, key, node) =>
          key === "href" && node.tagName === "a" && markdownFilePath(url) !== undefined
            ? url : defaultUrlTransform(url)}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

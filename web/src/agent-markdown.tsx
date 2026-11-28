import { createContext, useContext, type AnchorHTMLAttributes, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import { codexFileMarkdown, prepareAgentMarkdown } from "./codex-file-markdown";
import { ReferencedFileCard } from "./files";

const externalLink = /^https?:\/\//i;
const scheme = /^[a-z][a-z\d+.-]*:/i;
const drive = /^[a-z]:[\\/]/i;

type FileContextValue = {
  workId: string;
  token?: string;
  fileRevision?: number;
  streaming: boolean;
};

const FileContext = createContext<FileContextValue>({ workId: "", streaming: false });

function decodePath(path: string) {
  try { return decodeURIComponent(path); }
  catch { return path; }
}

export function localFileUrl(value: string) {
  const bare = value.split(/[?#]/, 1)[0];
  const match = /^file:\/\/([^/]*)([\s\S]*)$/i.exec(bare);
  if (!match) return;
  if (match[1] && match[1].toLowerCase() !== "localhost") return;
  const path = decodePath(match[2] || "").replace(/^\/(?=[a-z]:[\\/])/i, "");
  if (!path || /^[\\/]{2}/.test(path)) return;
  return path;
}

function looksLikeWebAddress(path: string) {
  const first = path.split(/[\\/]/, 1)[0];
  if (/^www\./i.test(first)) return true;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|info|travel|ar|uy|cl|br|es)$/i.test(first);
}

function isLocalFile(path: string) {
  if (!path || looksLikeWebAddress(path) || (scheme.test(path) && !drive.test(path))) return false;
  return drive.test(path) || /[\\/]/.test(path);
}

export function markdownFilePath(url: string) {
  if (/^file:\/\//i.test(url)) return localFileUrl(url);
  if (!url || url.startsWith("#")) return;
  const path = decodePath(url.split(/[?#]/, 1)[0]);
  if (!isLocalFile(path)) return;
  return path;
}

function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || "Archivo";
}

function transformUrl(url: string, key: string, node: { tagName?: string }) {
  return key === "href" && node.tagName === "a" && markdownFilePath(url) !== undefined
    ? url
    : defaultUrlTransform(url);
}

function FileReference({ path, live = false }: { path: string; live?: boolean }) {
  const context = useContext(FileContext);
  if (/^file:\/\//i.test(path)) {
    const local = localFileUrl(path);
    if (!local) return <span>{path}</span>;
    path = local;
  }
  const local = !live && isLocalFile(path);
  const url = local && path && !context.streaming
    ? `/files?${new URLSearchParams({ work: context.workId, reference: path })}`
    : undefined;
  return (
    <ReferencedFileCard
      name={fileName(path)}
      url={url}
      token={context.token}
      fileRevision={context.fileRevision}
    />
  );
}

function MarkdownLink({
  href = "",
  children,
}: {
  href?: string;
  children?: ReactNode;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (externalLink.test(href)) {
    return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  }
  const path = markdownFilePath(href);
  if (!path) return <span>{children}</span>;
  return (
    <span>
      {children}
      {children ? " " : null}
      <FileReference path={path} />
    </span>
  );
}

function DirectiveSpan({
  node,
  children,
  ...props
}: {
  node?: { properties?: Record<string, unknown> };
  children?: ReactNode;
}) {
  const path = node?.properties?.dataFilePath;
  if (typeof path !== "string") return <span {...props}>{children}</span>;
  return <FileReference path={path} live={node?.properties?.dataFileLive === "true" || node?.properties?.dataFileLive === true} />;
}

const components: Components = {
  a: ({ node: _, href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  span: ({ node, children, ...props }) => (
    <DirectiveSpan node={node as { properties?: Record<string, unknown> }} {...props}>{children}</DirectiveSpan>
  ),
};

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
  const prepared = prepareAgentMarkdown(text, !!streaming);
  return (
    <FileContext.Provider value={{ workId, token, fileRevision, streaming: !!streaming }}>
      <div className="markdown [overflow-wrap:anywhere]">
        <ReactMarkdown
          skipHtml
          remarkPlugins={[codexFileMarkdown(prepared.marks)]}
          urlTransform={transformUrl}
          components={components}
        >
          {prepared.text}
        </ReactMarkdown>
      </div>
    </FileContext.Provider>
  );
}

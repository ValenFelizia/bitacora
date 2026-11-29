import { createContext, useContext, useEffect, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import { codexFileMarkdown, prepareAgentMarkdown, remarkGfmTable } from "./codex-file-markdown";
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

export function markdownFilePath(url: string) {
  if (/^file:/i.test(url)) return localFileUrl(url);
  const path = decodePath(url.split(/[?#]/, 1)[0]);
  if (!path || /^(?:www\.|\/\/|\\\\)/i.test(path)) return;
  if (drive.test(path)) return path;
  if (scheme.test(path)) return;
  if (/^\.\.?[\\/]/.test(path) || path.includes("\\")) return path;
  const last = path.split("/").at(-1) || "";
  return path.includes("/") && /\.[a-z\d]{1,10}$/i.test(last) ? path : undefined;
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
    if (!local) return <span>{fileName(path)}</span>;
    path = local;
  }
  const url = path && !live && !context.streaming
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

function TableScroll({ children }: { children?: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState("Tabla");
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const headers = [...element.querySelectorAll("th")]
      .map((cell) => cell.textContent?.trim())
      .filter(Boolean);
    setLabel(headers.length ? `Tabla: ${headers.join(", ")}` : "Tabla");
    const measure = () => setScrollable(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [children]);
  return (
    <div ref={frame} className="table-scroll" role="region" aria-label={label} tabIndex={scrollable ? 0 : undefined}>
      <table>{children}</table>
    </div>
  );
}

const components: Components = {
  a: ({ node: _, href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  span: ({ node, children, ...props }) => (
    <DirectiveSpan node={node as { properties?: Record<string, unknown> }} {...props}>{children}</DirectiveSpan>
  ),
  table: ({ children }) => <TableScroll>{children}</TableScroll>,
  th: ({ node: _, children, ...props }) => <th {...props} scope="col">{children}</th>,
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
          remarkPlugins={[remarkGfmTable, codexFileMarkdown(prepared.marks)]}
          urlTransform={transformUrl}
          components={components}
        >
          {prepared.text}
        </ReactMarkdown>
      </div>
    </FileContext.Provider>
  );
}

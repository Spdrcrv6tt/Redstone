"use client";

import { createContext, memo, useContext, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { marked, type Token } from "marked";
import type { Source } from "@/lib/types";
import { CodeBlock } from "./CodeBlock";

const SourcesContext = createContext<Source[]>([]);

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/** Turns "[3]" in prose into a citation link to the reply's third source. */
function remarkCitations() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (!node.children) return;
      const out: MdNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && child.value && /\[\d{1,3}\]/.test(child.value)) {
          const re = /\[(\d{1,3})\]/g;
          let last = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(child.value))) {
            if (m.index > last) out.push({ type: "text", value: child.value.slice(last, m.index) });
            out.push({ type: "link", url: `#cite-${m[1]}`, children: [{ type: "text", value: m[1] }] });
            last = m.index + m[0].length;
          }
          if (last < child.value.length) out.push({ type: "text", value: child.value.slice(last) });
        } else {
          if (child.type !== "link" && child.type !== "inlineCode" && child.type !== "code") walk(child);
          out.push(child);
        }
      }
      node.children = out;
    };
    walk(tree);
  };
}

function Anchor({ href, children }: { href?: string; children?: React.ReactNode }) {
  const sources = useContext(SourcesContext);
  if (href?.startsWith("#cite-")) {
    const n = Number(href.slice(6));
    const src = sources[n - 1];
    if (!src) return <>[{children}]</>;
    let host = "";
    try {
      host = new URL(src.url).hostname.replace(/^www\./, "");
    } catch {
      /* keep empty */
    }
    return (
      <a className="cite" href={src.url} target="_blank" rel="noreferrer" title={`${src.title}\n${host}`}>
        {n}
      </a>
    );
  }
  const external = !!href && /^https?:/i.test(href);
  return (
    <a href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
      {children}
    </a>
  );
}

function Img({ src, alt }: { src?: string | Blob; alt?: string }) {
  if (typeof src !== "string") return null;
  const safe = /^https?:/i.test(src) ? `/api/image-proxy?url=${encodeURIComponent(src)}` : src.startsWith("/api/") ? src : "";
  // eslint-disable-next-line @next/next/no-img-element
  return safe ? <img src={safe} alt={alt ?? ""} loading="lazy" /> : null;
}

const components: Components = {
  a: ({ href, children }) => <Anchor href={href}>{children}</Anchor>,
  img: ({ src, alt }) => <Img src={src} alt={alt} />,
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
};

const remarkPlugins = [remarkGfm, [remarkMath, { singleDollarTextMath: true }], remarkCitations] as never[];
const rehypePlugins = [[rehypeKatex, { throwOnError: false, strict: false }]] as never[];

/** One top-level Markdown block. Memoized on its source, so finished blocks never re-parse while a reply streams. */
const Block = memo(function Block({ raw }: { raw: string }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
      {raw}
    </ReactMarkdown>
  );
});

interface Props {
  text: string;
  streaming: boolean;
  sources: Source[];
  messageId: string;
}

export const Markdown = memo(function Markdown({ text, streaming, sources, messageId }: Props) {
  const tokens = useMemo<Token[]>(() => marked.lexer(text, { gfm: true }), [text]);
  let codeIndex = 0;
  const lastIdx = tokens.findLastIndex((t) => t.type !== "space");
  return (
    <SourcesContext.Provider value={sources}>
      <div className="md">
        {tokens.map((t, i) => {
          if (t.type === "space") return null;
          if (t.type === "code") {
            const idx = codeIndex++;
            return (
              <CodeBlock
                key={`c${idx}`}
                code={t.text}
                info={(t as { lang?: string }).lang}
                streaming={streaming && i === lastIdx}
                messageId={messageId}
              />
            );
          }
          return <Block key={i} raw={t.raw} />;
        })}
      </div>
    </SourcesContext.Provider>
  );
});

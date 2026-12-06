"use client";

import { createContext, memo, useContext, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { marked, type Token } from "marked";
import type { Source } from "@/lib/types";
import { escapeCurrency, hasMath } from "@/lib/dollars";
import { CodeBlock } from "./CodeBlock";

const SourcesContext = createContext<Source[]>([]);

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/**
 * Turns "[3]" in prose into a citation link to the reply's third source. The space before a marker goes into the
 * link ("-sp"), so a marker with no source behind it (the model cited without searching) can vanish cleanly. One
 * glued to a word ("-w", as in arr[3]) is probably not a citation, and stays as text when nothing matches it.
 */
function remarkCitations() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (!node.children) return;
      const out: MdNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && child.value && /\[[1-9]\d{0,2}\]/.test(child.value)) {
          // Sources count from 1: "[0]" is always text.
          const re = /\[([1-9]\d{0,2})\]/g;
          let last = 0;
          let wasGlued = false;
          let m: RegExpExecArray | null;
          while ((m = re.exec(child.value))) {
            let before = child.value.slice(last, m.index);
            const spaced = before.endsWith(" ");
            // In m[2][3] the second index is glued too: it follows the first with nothing between.
            const glued: boolean = /[\p{L}\p{N}_]$/u.test(before) || (wasGlued && before === "");
            wasGlued = glued;
            if (spaced) before = before.slice(0, -1);
            if (before) out.push({ type: "text", value: before });
            const url = `#cite-${m[1]}${spaced ? "-sp" : ""}${glued ? "-w" : ""}`;
            out.push({ type: "link", url, children: [{ type: "text", value: m[1] }] });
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
  const cite = href ? /^#cite-(\d+)(-sp)?(-w)?$/.exec(href) : null;
  if (cite) {
    const n = Number(cite[1]);
    const src = sources[n - 1];
    // No such source: glued to a word, it's text (arr[3]); otherwise the reply cited without searching. Show nothing.
    if (!src) return cite[3] ? <>[{n}]</> : null;
    let host = "";
    try {
      host = new URL(src.url).hostname.replace(/^www\./, "");
    } catch {
      /* keep empty */
    }
    return (
      <>
        {cite[2] && " "}
        <a className="cite" href={src.url} target="_blank" rel="noreferrer" title={`${src.title}\n${host}`}>
          {n}
        </a>
      </>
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

interface Plugins {
  remark: never[];
  rehype: never[];
}
const plainPlugins: Plugins = { remark: [remarkGfm, remarkCitations] as never[], rehype: [] };
// Math support (KaTeX, src/lib/math.ts) loads the first time a block has a dollar sign in it: it is over a third of
// the app's JavaScript, and most replies have no math. Math only ever starts with "$", so other blocks parse the same
// either way.
let mathPlugins: Plugins | null = null;
let mathLoad: Promise<unknown> | null = null;
function loadMath() {
  mathLoad ??= import("@/lib/math").then(
    (m) => {
      mathPlugins = { remark: [remarkGfm, m.mathRemark, remarkCitations] as never[], rehype: [m.mathRehype] as never[] };
    },
    () => {
      // Not loaded (offline, or a deploy since this page opened): the math stays as text; try again next time.
      mathLoad = null;
    },
  );
  return mathLoad;
}

/** One top-level Markdown block. Memoized on its source, so finished blocks never re-parse while a reply streams. */
const Block = memo(function Block({ raw }: { raw: string }) {
  // Prices are money, not math (dollars.ts); a block with only prices doesn't load KaTeX at all.
  const text = useMemo(() => escapeCurrency(raw), [raw]);
  const wantsMath = hasMath(text);
  const [, setMathReady] = useState(!!mathPlugins);
  useEffect(() => {
    if (wantsMath && !mathPlugins) void loadMath().then(() => setMathReady(!!mathPlugins));
  }, [wantsMath]);
  const p = wantsMath && mathPlugins ? mathPlugins : plainPlugins;
  return (
    <ReactMarkdown remarkPlugins={p.remark} rehypePlugins={p.rehype} components={components}>
      {text}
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

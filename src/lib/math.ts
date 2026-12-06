// Math in replies ($x^2$, $$...$$). KaTeX is the largest piece of the app's JavaScript, so Markdown.tsx loads this
// module only when a reply has a dollar sign in it; most replies never need it.
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

export const mathRemark = [remarkMath, { singleDollarTextMath: true }];
export const mathRehype = [rehypeKatex, { throwOnError: false, strict: false }];

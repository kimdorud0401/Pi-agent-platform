import { createElement } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Images stay blocked (also for GFM syntax); tables scroll via `.md table` in style.css.
// `components` lets a caller take over elements (the wiki viewer handles links).
export const Md = ({ text, components }: { text: string; components?: Components }) =>
  createElement(Markdown, { remarkPlugins: [remarkGfm], disallowedElements: ["img"], unwrapDisallowed: true, components }, text);

import { createElement } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Images stay blocked (also for GFM syntax); tables scroll via `.md table` in style.css.
export const Md = ({ text }: { text: string }) =>
  createElement(Markdown, { remarkPlugins: [remarkGfm], disallowedElements: ["img"], unwrapDisallowed: true }, text);

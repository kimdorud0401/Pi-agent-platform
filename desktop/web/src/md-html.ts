import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Md } from "./md.ts";

// Test-only (not imported by the app): the root test runner cannot resolve react itself.
export const mdHtml = (text: string) => renderToStaticMarkup(createElement(Md, { text }));

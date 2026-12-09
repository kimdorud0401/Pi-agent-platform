import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Md } from "./md.ts";
import { frameProps } from "./visual.ts";

// Test-only (not imported by the app): the root test runner cannot resolve react itself.
export const mdHtml = (text: string, files?: (path: string) => string) => renderToStaticMarkup(createElement(Md, { text, files }));
export const frameHtml = (doc: string) => renderToStaticMarkup(createElement("iframe", frameProps(doc)));

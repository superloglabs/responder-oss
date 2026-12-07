import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  editionSeoMetadataForPath,
  notFoundDocument,
  prerenderedApplicationRoutes,
  publicDocumentRoutes,
  renderPublicRoute,
} from "../.prerender/prerender-entry.js";

const applicationRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distRoot = path.join(applicationRoot, "dist");
const shell = await readFile(path.join(distRoot, "index.html"), "utf8");

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderHead(metadata) {
  const meta = metadata.meta
    .map(
      (tag) =>
        `<meta data-responder-seo="" ${tag.attribute}="${escapeHtml(tag.key)}" content="${escapeHtml(tag.content)}">`,
    )
    .join("\n    ");
  const jsonLd = JSON.stringify(metadata.jsonLd).replaceAll("<", "\\u003c");

  return [
    `<title>${escapeHtml(metadata.title)}</title>`,
    meta,
    `<link data-responder-seo="" rel="canonical" href="${escapeHtml(metadata.canonicalUrl)}">`,
    `<script data-responder-seo="" type="application/ld+json">${jsonLd}</script>`,
  ].join("\n    ");
}

function renderApplicationHead(title) {
  return [
    `<title>${escapeHtml(title)}</title>`,
    '<meta data-responder-seo="" name="robots" content="noindex">',
  ].join("\n    ");
}

function renderNotFoundHead() {
  return [
    "<title>Page not found · Superlog</title>",
    '<meta data-responder-seo="" name="robots" content="noindex">',
  ].join("\n    ");
}

// Without a head of its own, a page keeps the shell's title and description.
function renderDocument(pathname, head) {
  const markup = renderPublicRoute(pathname);
  const document = head
    ? shell
        .replace(/\s*<meta\s+name="description"[\s\S]*?\/>/, "")
        .replace(/\s*<title>[\s\S]*?<\/title>/, "")
        .replace("</head>", () => `    ${head}\n  </head>`)
    : shell;
  // Replacer functions insert the text literally, without $ patterns.
  return document.replace('<div id="root"></div>', () => `<div id="root">${markup}</div>`);
}

await writeFile(path.join(distRoot, "app.html"), shell);

for (const route of publicDocumentRoutes) {
  const metadata = editionSeoMetadataForPath(route.pathname);
  const output = path.join(distRoot, route.output);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(
    output,
    renderDocument(route.pathname, metadata ? renderHead(metadata) : undefined),
  );
}

for (const route of prerenderedApplicationRoutes) {
  const output = path.join(distRoot, route.output);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(
    output,
    renderDocument(route.pathname, renderApplicationHead(route.title)),
  );
}

await writeFile(
  path.join(distRoot, notFoundDocument.output),
  renderDocument(notFoundDocument.pathname, renderNotFoundHead()),
);

await rm(path.join(applicationRoot, ".prerender"), {
  force: true,
  recursive: true,
});

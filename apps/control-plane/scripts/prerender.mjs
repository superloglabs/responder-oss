import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  editionSeoMetadataForPath,
  notFoundDocument,
  prerenderedApplicationRoutes,
  publicDocumentRoutes,
  renderApplicationRoute,
  renderPublicRoute,
} from "../.prerender/prerender-entry.js";

const applicationRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distRoot = path.join(applicationRoot, "dist");
const shell = await readFile(path.join(distRoot, "index.html"), "utf8");
const manifestPath = path.join(distRoot, ".vite", "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

// The scripts and stylesheets a module needs beyond what the shell already
// loads: its chunk, the chunks it imports, and their CSS.
function moduleAssets(source) {
  const entry = manifest[source];
  if (!entry) throw new Error(`The build has no chunk for ${source}`);
  const scripts = new Set();
  const styles = new Set();
  const visit = (key) => {
    const chunk = manifest[key];
    if (!chunk || chunk.isEntry || scripts.has(chunk.file)) return;
    scripts.add(chunk.file);
    for (const file of chunk.css ?? []) styles.add(file);
    for (const child of chunk.imports ?? []) visit(child);
  };
  visit(source);
  const loaded = (file) => shell.includes(`/${file}"`);
  return {
    scripts: [...scripts].filter((file) => !loaded(file)),
    styles: [...styles].filter((file) => !loaded(file)),
  };
}

// A prerendered page renders its lazily loaded module at once, so its
// document fetches that module with the shell instead of after it.
function renderModuleLinks(source) {
  const { scripts, styles } = moduleAssets(source);
  return [
    ...styles.map((file) => `<link rel="stylesheet" crossorigin href="/${escapeHtml(file)}">`),
    ...scripts.map((file) => `<link rel="modulepreload" crossorigin href="/${escapeHtml(file)}">`),
  ].join("\n    ");
}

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
async function renderDocument(route, head, render = renderPublicRoute) {
  const markup = await render(route.pathname);
  const links = renderModuleLinks(route.module);
  const titled = head
    ? shell
        .replace(/\s*<meta\s+name="description"[\s\S]*?\/>/, "")
        .replace(/\s*<title>[\s\S]*?<\/title>/, "")
    : shell;
  const extraHead = [head, links].filter(Boolean).join("\n    ");
  const document = extraHead
    ? titled.replace("</head>", () => `    ${extraHead}\n  </head>`)
    : titled;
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
    await renderDocument(route, metadata ? renderHead(metadata) : undefined),
  );
}

for (const route of prerenderedApplicationRoutes) {
  const output = path.join(distRoot, route.output);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(
    output,
    await renderDocument(route, renderApplicationHead(route.title), renderApplicationRoute),
  );
}

await writeFile(
  path.join(distRoot, notFoundDocument.output),
  await renderDocument(notFoundDocument, renderNotFoundHead()),
);

// The manifest only feeds this script; the site does not serve it.
await rm(path.join(distRoot, ".vite"), { force: true, recursive: true });

await rm(path.join(applicationRoot, ".prerender"), {
  force: true,
  recursive: true,
});

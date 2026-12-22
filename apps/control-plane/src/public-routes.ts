import { editionPublicDocumentPathnames } from "./edition-metadata";

export const blogArticlePath =
  "/blog/kill-alert-fatigue-automating-on-call-with-ai";

const corePublicDocumentPathnames = [
  "/",
  "/enterprise",
  "/blog",
  "/team",
  "/privacy",
  "/tos",
  "/sms",
  blogArticlePath,
  "/blog/quieter-incidents-slack-and-connectors",
];

export function normalizedDocumentPathname(pathname: string) {
  const trimmed = pathname.replace(/\/+$/u, "");
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function documentOutput(pathname: string) {
  return pathname === "/" ? "index.html" : `${pathname.slice(1)}/index.html`;
}

export const publicDocumentPathnames: readonly string[] = [
  ...new Set(
    [...corePublicDocumentPathnames, ...editionPublicDocumentPathnames].map(
      normalizedDocumentPathname,
    ),
  ),
];

// The module each prerendered document preloads, so it hydrates without
// waiting for its lazily loaded page.
const publicPageModule = "src/edition-pages.tsx";

export const publicDocumentRoutes = publicDocumentPathnames.map((pathname) => ({
  module: publicPageModule,
  output: documentOutput(pathname),
  pathname,
}));

// Application pages the build renders to a document of their own, so their
// first paint shows the page's loading state instead of an empty shell. They
// are not public pages: they carry noindex and stay out of the sitemap.
export const prerenderedApplicationRoutes = [
  {
    module: "src/pages/telemetry-start.tsx",
    output: documentOutput("/telemetry/start"),
    pathname: "/telemetry/start",
    title: "Set up Superlog with your coding agent",
  },
] as const;

// The build renders the application's not-found page to this file. Hosting
// serves it, with a 404 status, for any address that is neither a public page
// nor an application path.
export const notFoundDocument = {
  module: publicPageModule,
  output: "404.html",
  pathname: "/404",
} as const;

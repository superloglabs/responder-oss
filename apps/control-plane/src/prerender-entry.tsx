import { renderToString } from "react-dom/server";
import { prerender } from "react-dom/static";
import { StaticRouter } from "react-router-dom";
import { Application } from "./application";
import { editionSeoMetadataForPath } from "./edition-metadata";
import { notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes } from "./public-routes";

export { editionSeoMetadataForPath, notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes };

function routeElement(pathname: string) {
  return (
    <StaticRouter location={pathname}>
      <Application />
    </StaticRouter>
  );
}

// Waits for lazily loaded pages, so the document holds the page's content
// rather than its loading fallback.
export async function renderPublicRoute(pathname: string): Promise<string> {
  const { prelude } = await prerender(routeElement(pathname));
  return new Response(prelude).text();
}

// An application page is rendered without waiting for its code, so the
// document holds the page's loading state.
export function renderApplicationRoute(pathname: string): string {
  return renderToString(routeElement(pathname));
}

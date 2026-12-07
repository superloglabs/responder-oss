import { prerender } from "react-dom/static";
import { StaticRouter } from "react-router-dom";
import { Application } from "./application";
import { editionSeoMetadataForPath } from "./edition-metadata";
import { notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes } from "./public-routes";

export { editionSeoMetadataForPath, notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes };

// Waits for lazily loaded pages, so the document holds the page's content
// rather than its loading fallback.
export async function renderPublicRoute(pathname: string): Promise<string> {
  const { prelude } = await prerender(
    <StaticRouter location={pathname}>
      <Application />
    </StaticRouter>,
  );
  return new Response(prelude).text();
}

import { prerender } from "react-dom/static";
import { StaticRouter } from "react-router-dom";
import { Application } from "./application";
import { editionSeoMetadataForPath } from "./edition-metadata";
import { notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes } from "./public-routes";

export { editionSeoMetadataForPath, notFoundDocument, prerenderedApplicationRoutes, publicDocumentRoutes };

// Renders a page to HTML after its lazily loaded code has rendered, so the
// browser hydrates the same markup instead of switching to client rendering.
// A render error fails the build rather than shipping a fallback.
export async function renderRoute(pathname: string): Promise<string> {
  const errors: unknown[] = [];
  const { prelude } = await prerender(
    <StaticRouter location={pathname}>
      <Application />
    </StaticRouter>,
    { onError: (error) => void errors.push(error) },
  );
  if (errors.length > 0) {
    throw new AggregateError(errors, `Prerendering ${pathname} failed`);
  }
  return new Response(prelude).text();
}

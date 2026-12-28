import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { authErrorCode } from "../auth-error-code";
import { authClient } from "../auth-client";
import { resetBrowserAnalytics } from "../browser-analytics";
import { telemetryPricePerGb, telemetryTrialDays } from "../components/telemetry-trial";
import {
  chooseProduct,
  useOrganizationCapabilities,
  useWorkspaceProducts,
  type WorkspaceProduct,
} from "../organization-capabilities";
import { homePath, telemetryOnboardingPath } from "../primary-navigation";
import { useDocumentTitle } from "../use-document-title";
import "./product-choice.css";

const choices: Array<{ action: string; description: string; product: WorkspaceProduct; terms: string; title: string; to: string }> = [
  {
    action: "Set up Signal",
    description: "Already have a telemetry provider? Signal connects to it and finds bugs other tools miss.",
    product: "signal",
    terms: "5 free findings, then from $100 per month",
    title: "Find bugs in my telemetry",
    to: "/signal/setup",
  },
  {
    action: "Set up Telemetry",
    description: "Or migrate from the tool you use today.",
    product: "telemetry",
    terms: `${telemetryTrialDays} days free, then ${telemetryPricePerGb} per GB`,
    title: "Store my telemetry in Superlog",
    to: telemetryOnboardingPath,
  },
];

// The first page of a new workspace: what it will use Superlog for. It gets
// only the product chosen; Settings can turn the other on later.
export function ProductChoicePage() {
  useDocumentTitle("Choose Signal or Telemetry");
  const navigate = useNavigate();
  const capabilities = useOrganizationCapabilities();
  const { refresh } = useWorkspaceProducts();
  const email = authClient.useSession().data?.user.email;
  const [pending, setPending] = useState<WorkspaceProduct | "sign-out" | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!capabilities.includes("onboarding") && pending === null) return <Navigate replace to={homePath(capabilities)} />;

  async function choose(product: WorkspaceProduct, to: string) {
    setPending(product);
    setError(null);
    try {
      await chooseProduct(product);
      await refresh();
      navigate(to);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not turn it on. Try again.");
      setPending(null);
    }
  }

  async function signOut() {
    setPending("sign-out");
    setError(null);
    const result = await authClient.signOut();
    if (result.error) {
      console.error(JSON.stringify({ event: "sign_out_failed", source: "product_choice", errorCode: authErrorCode(result.error) }));
      setError("Could not log out. Try again.");
      setPending(null);
      return;
    }
    await resetBrowserAnalytics();
    window.location.assign("/app");
  }

  return (
    <main className="authPage">
      <section className="productChoice">
        <div className="authBrand"><img alt="Superlog" draggable={false} src="/superlog-mark.svg" /></div>
        <div className="authIntro"><h1>What do you want to do with Superlog?</h1></div>
        <div className="productChoice__options">
          {choices.map((choice) => (
            <article aria-labelledby={`choice-${choice.product}`} className="productChoice__option" key={choice.product}>
              <div className="productChoice__copy">
                <h2 id={`choice-${choice.product}`}>{choice.title}</h2>
                <p>{choice.description}</p>
              </div>
              <div className="productChoice__action">
                <button
                  aria-busy={pending === choice.product}
                  className="button button--primary authSubmit"
                  disabled={pending !== null}
                  onClick={() => void choose(choice.product, choice.to)}
                  type="button"
                >
                  {choice.action}
                </button>
                <p>{choice.terms}</p>
              </div>
            </article>
          ))}
        </div>
        {error ? <p className="productChoice__error" role="alert">{error}</p> : null}
        <p className="authTerms">
          {email ? `Signed in as ${email}. ` : null}
          <button className="productChoice__switch" disabled={pending !== null} onClick={() => void signOut()} type="button">
            Use a different account
          </button>
        </p>
      </section>
    </main>
  );
}

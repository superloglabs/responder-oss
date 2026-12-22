import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useDialogFocusTrap } from "../use-dialog-focus-trap";

export function BraintrustConnectionDialog({
  connectUrl,
  open,
  onCancel,
  returnTo,
}: {
  connectUrl: string;
  open: boolean;
  onCancel: () => void;
  returnTo: string;
}) {
  const [apiKey, setApiKey] = useState("");
  const [orgName, setOrgName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocusTrap(dialogRef, open);
  const cancel = useCallback(() => {
    setApiKey("");
    setOrgName("");
    setError(null);
    onCancel();
  }, [onCancel]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) cancel();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [cancel, isSubmitting, open]);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    setError(null);
    setIsSubmitting(true);
    try {
      const response = await fetch(connectUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          apiKey,
          ...(orgName.trim() ? { orgName: orgName.trim() } : {}),
          returnTo,
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: string; redirectUrl?: string }
        | null;
      if (!response.ok || !body?.redirectUrl) {
        throw new Error(body?.error ?? "Unable to connect Braintrust");
      }
      window.location.assign(body.redirectUrl);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to connect Braintrust",
      );
      setIsSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="siteDialogBackdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSubmitting) cancel();
      }}
    >
      <section
        aria-labelledby="braintrust-connection-title"
        aria-modal="true"
        className="siteDialog siteDialog--credentials"
        ref={dialogRef}
        role="dialog"
      >
        <header className="siteDialog__header">
          <span>Connect Braintrust</span>
          <h2 id="braintrust-connection-title">Add organization context</h2>
          <p>
            Responder encrypts the API key and exposes only reviewed,
            read-only investigation tools.
          </p>
        </header>

        <form className="siteDialog__form" onSubmit={connect}>
          <ol className="siteDialog__instructions">
            <li>In Braintrust, open <strong>Settings → API keys</strong>.</li>
            <li>Create a key scoped to the organization the Agent should read.</li>
            <li>Paste it below. US, EU, and self-hosted data planes are found from the key.</li>
          </ol>
          <label className="siteDialog__field">
            <span>API key</span>
            <input
              autoComplete="off"
              disabled={isSubmitting}
              maxLength={4_096}
              onChange={(event) => {
                setApiKey(event.target.value);
                setError(null);
              }}
              placeholder="sk-…"
              required
              spellCheck={false}
              type="password"
              value={apiKey}
            />
          </label>
          <label className="siteDialog__field">
            <span>Organization name (only if the key reaches several)</span>
            <input
              autoComplete="off"
              disabled={isSubmitting}
              maxLength={256}
              onChange={(event) => {
                setOrgName(event.target.value);
                setError(null);
              }}
              spellCheck={false}
              value={orgName}
            />
          </label>
          <p className="siteDialog__oauthNote">
            Braintrust API keys carry the permissions of the person who created
            them. Responder blocks write tools even though the key can authorize them.
          </p>

          {error ? <p className="siteDialog__error" role="alert">{error}</p> : null}

          <footer className="siteDialog__footer">
            <button
              className="button button--secondary button--small"
              disabled={isSubmitting}
              onClick={cancel}
              type="button"
            >
              Cancel
            </button>
            <button
              className="button button--primary button--small"
              disabled={isSubmitting || !apiKey.trim()}
              type="submit"
            >
              {isSubmitting ? (
                <><span aria-hidden="true" className="buttonSpinner" />Verifying…</>
              ) : "Connect Braintrust"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

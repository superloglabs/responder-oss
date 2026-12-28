import { type ReactNode, useState } from "react";
import { Button } from "../design-system";
import { SettingsRow } from "../signal/shared";
import { failureMessage } from "../signal/use-billing";

// What the product sections of the Billing page share.

export function Section({ action, children, description, title }: {
  action?: ReactNode;
  children: ReactNode;
  description?: string;
  title: string;
}) {
  return (
    <section aria-label={title} className="signalSettingsGroup">
      <div className="billingSection__head">
        <div><h3>{title}</h3>{description ? <p>{description}</p> : null}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

// A row that ends or keeps a plan. Ending asks once more in place.
export function CancelRow({ action, canceling, description, keepLabel, label, onCancel, onKeep }: {
  action: string;
  // Whether the plan is already set to end.
  canceling: boolean;
  description: string;
  keepLabel: string;
  label: string;
  onCancel: () => Promise<unknown>;
  onKeep: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(change: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await change();
      setConfirming(false);
    } catch (cause) {
      setError(failureMessage(cause, "Could not change the plan."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsRow
      description={error ? <span className="signalError" role="alert">{error}</span> : description}
      label={canceling ? keepLabel : label}
    >
      {canceling ? (
        <Button disabled={busy} onClick={() => void run(onKeep)}>{busy ? "Saving…" : "Keep plan"}</Button>
      ) : confirming ? (
        <span className="signalRowActions">
          <Button disabled={busy} onClick={() => setConfirming(false)}>Keep it</Button>
          <Button disabled={busy} onClick={() => void run(onCancel)} variant="danger">{busy ? "Canceling…" : "Confirm cancellation"}</Button>
        </span>
      ) : (
        <Button className="billingCancel" onClick={() => setConfirming(true)}>{action}</Button>
      )}
    </SettingsRow>
  );
}

export function Meter({ label, max, value }: { label: string; max: number; value: number }) {
  return (
    <div aria-label={label} aria-valuemax={max} aria-valuemin={0} aria-valuenow={Math.min(value, max)} className="signalMeter" role="meter">
      <span style={{ width: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

import { CheckIcon } from "@phosphor-icons/react";

// The telemetry plan offered to workspaces that sign up from an MCP client:
// a 7-day trial that needs a card, then a price per GB of any signal.
export const telemetryTrialDays = 7;
export const telemetryPricePerGb = "$0.04";

const included = [
  "Logs, traces, and metrics, all at the same rate",
  "Dashboards, alerts, and error issues included",
  "Cancel any time in Settings",
];

export function TelemetryTrialPrice() {
  return (
    <div className="mcpSignupPrice">
      <div className="mcpSignupPrice__rate">
        <span>
          <strong>{telemetryPricePerGb}</strong> per GB
        </span>
        <span>after {telemetryTrialDays} days</span>
      </div>
      <ul className="mcpSignupPrice__included">
        {included.map((line) => (
          <li key={line}>
            <CheckIcon aria-hidden="true" size={14} weight="bold" />
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

const setupSteps = [
  {
    detail: "Add OpenTelemetry to your code, connect Vercel, AWS, Railway, or Google Cloud, or both.",
    title: "Send your telemetry",
  },
  { detail: "One for everything worth watching in your services.", title: "Build your dashboards" },
  { detail: "For every fault a person or an agent should look at, posted to Slack.", title: "Add alerts" },
];

// What the agent does after the person returns to it.
export function McpSetupSteps() {
  return (
    <ol className="mcpSignupSteps">
      {setupSteps.map((step, index) => (
        <li key={step.title}>
          <span className="mcpSignupSteps__number">{index + 1}</span>
          <span className="mcpSignupSteps__body">
            <strong>{step.title}</strong>
            <span>{step.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

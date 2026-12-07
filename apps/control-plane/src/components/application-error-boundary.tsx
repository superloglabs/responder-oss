import { Component, type ErrorInfo, type ReactNode } from "react";
import { monitoring } from "../monitoring";
import { ApplicationError } from "./application-error";

interface State {
  error: unknown;
  eventId?: string;
}

// Shows the error page when rendering fails and reports the error to Sentry,
// which may still be loading; the reference appears once Sentry has it.
export class ApplicationErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? new Error("Rendering failed") };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    monitoring.captureBoundaryError(error, info.componentStack, (eventId) => {
      if (eventId) this.setState({ eventId });
    });
  }

  render() {
    return this.state.error ? <ApplicationError eventId={this.state.eventId} /> : this.props.children;
  }
}

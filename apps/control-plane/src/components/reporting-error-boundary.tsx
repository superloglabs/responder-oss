import { Component, type ErrorInfo, type ReactNode } from "react";
import { monitoring } from "../monitoring";

interface Props {
  children: ReactNode;
  // What to show instead of the children; the Sentry reference arrives once
  // Sentry has recorded the error, which may still be loading.
  fallback: (eventId: string | undefined) => ReactNode;
}

interface State {
  failed: boolean;
  eventId?: string;
}

// Renders the fallback when the children fail to render, and reports the error.
export class ReportingErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    // Any thrown value counts, including falsy ones such as 0 or "".
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    monitoring.captureBoundaryError(error, info.componentStack, (eventId) => {
      if (eventId) this.setState({ eventId });
    });
  }

  render() {
    return this.state.failed ? this.props.fallback(this.state.eventId) : this.props.children;
  }
}

import { useEffect, useState } from "react";
import { fetchTelemetryArchive } from "./telemetry-archive-api";

// Whether this workspace can archive telemetry in this cell, once known.
export function useTelemetryArchiveAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchTelemetryArchive()
      .then((state) => { if (!cancelled) setAvailable(state !== null); })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return available;
}

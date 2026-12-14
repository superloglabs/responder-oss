import { useEffect, useState } from "react";
import { fetchTelemetryArchive } from "./telemetry-archive-api";

// Whether this workspace can archive telemetry in this cell, once known. A
// failed check is tried again a few times before the tab stays hidden.
export function useTelemetryArchiveAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (attempt: number) => {
      fetchTelemetryArchive()
        .then((state) => { if (!cancelled) setAvailable(state !== null); })
        .catch(() => {
          if (!cancelled && attempt < 3) timer = setTimeout(() => check(attempt + 1), 2_000 * 2 ** attempt);
        });
    };
    check(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return available;
}

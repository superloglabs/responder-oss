import { useEffect, useRef, useState } from "react";
import type { SaveStatus } from "./shared";

// Saves each change as it is made, one at a time and in order. A change
// shows at once. The settings shown are the last saved ones plus the changes
// still waiting, so a failed save undoes only its own change. `write` saves a
// change on top of the settings saved so far and returns the result.
export function useSettingsSaver<Settings extends object>(
  settings: Settings,
  setSettings: (settings: Settings, saved?: boolean) => void,
  write: (saved: Settings, patch: Partial<Settings>) => Promise<Settings>,
) {
  const [status, setStatus] = useState<{ path: string; status: SaveStatus } | null>(null);
  const confirmed = useRef(settings);
  const pending = useRef<Array<Partial<Settings>>>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const failed = useRef(false);
  // Settings loaded again while nothing is saving are the saved ones.
  useEffect(() => { if (pending.current.length === 0) confirmed.current = settings; }, [settings]);
  const shown = () => pending.current.reduce<Settings>((next, patch) => ({ ...next, ...patch }), confirmed.current);

  function save(patch: Partial<Settings>, path: string) {
    if (pending.current.length === 0) failed.current = false;
    pending.current.push(patch);
    setSettings(shown());
    setStatus({ path, status: { state: "saving" } });
    queue.current = queue.current.then(async () => {
      try {
        confirmed.current = await write(confirmed.current, patch);
      } catch (failure) {
        failed.current = true;
        setStatus({ path, status: { state: "error", message: failure instanceof Error ? failure.message : "Could not save." } });
      }
      // Saves run in order, so this one is first.
      pending.current.shift();
      const done = pending.current.length === 0;
      setSettings(shown(), done);
      if (done && !failed.current) setStatus({ path, status: { state: "saved" } });
    });
  }
  return {
    save,
    // Fields saved some other way, such as the Discord webhook, join the
    // saved settings, so changes still saving are kept and not undone.
    saved(patch: Partial<Settings>) {
      confirmed.current = { ...confirmed.current, ...patch };
      setSettings(shown(), pending.current.length === 0);
    },
    status: (path: string) => status?.path === path ? status.status : null,
    fail: (message: string, path: string) => setStatus({ path, status: { state: "error", message } }),
  };
}

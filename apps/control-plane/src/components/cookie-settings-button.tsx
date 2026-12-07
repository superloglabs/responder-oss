import { consentPreferences } from "../consent-preferences";

export function CookieSettingsButton({ className }: { className?: string }) {
  return (
    <button className={className} onClick={() => consentPreferences.open()} type="button">
      Cookie settings
    </button>
  );
}

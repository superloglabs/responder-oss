export const explicitSignupStorageKey = "superlog_explicit_signup";

interface LegacySessionRoutingInput {
  explicitSignup: boolean;
  newSocialUser: boolean;
}

export function explicitSignupIntent(
  storedIntent: string | null,
  returnedSocialIntent: string | null,
): boolean {
  if (storedIntent === "email") return true;
  return Boolean(
    returnedSocialIntent && storedIntent === `social:${returnedSocialIntent}`,
  );
}

export function legacySessionRoutingIntent({
  explicitSignup,
  newSocialUser,
}: LegacySessionRoutingInput) {
  return {
    clearMarker: explicitSignup,
    lookupMarker: !explicitSignup,
    trackSocialSignup: newSocialUser,
  };
}

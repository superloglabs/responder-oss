// Validates a single IPv4 or IPv6 address typed into the blocklist.

function isValidIpv4Literal(value: string): boolean {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/u.test(value)) return false;
  return value.split(".").every((octet) => Number(octet) <= 255);
}

export function isValidIpLiteral(value: string): boolean {
  if (isValidIpv4Literal(value)) return true;
  if (!value.includes(":") || value.includes("/") || !/^[0-9a-fA-F:.]+$/u.test(value)) {
    return false;
  }
  if (/^:[^:]|[^:]:$/u.test(value)) return false;
  const doubleColonParts = value.split("::");
  if (doubleColonParts.length > 2) return false;

  // An embedded IPv4 address may only end the address, so it is allowed on the
  // right of "::" and never on the left.
  const parseSide = (side: string, allowIpv4Tail: boolean): number | null => {
    if (side === "") return 0;
    const parts = side.split(":");
    let hextetCount = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part) return null;
      if (part.includes(".")) {
        if (!allowIpv4Tail || i !== parts.length - 1 || !isValidIpv4Literal(part)) return null;
        hextetCount += 2;
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/u.test(part)) return null;
        hextetCount += 1;
      }
    }
    return hextetCount;
  };

  if (doubleColonParts.length === 1) {
    return parseSide(doubleColonParts[0]!, true) === 8;
  }
  const left = parseSide(doubleColonParts[0]!, false);
  const right = parseSide(doubleColonParts[1]!, true);
  if (left === null || right === null) return false;
  return left + right < 8;
}

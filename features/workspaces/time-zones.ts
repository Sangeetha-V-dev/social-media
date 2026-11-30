/**
 * IANA time zone names for the time zone pickers. Pure and client-safe, but call
 * `listTimeZones` on the server and pass the list down: the server and the browser can know
 * different lists, and a list built in both places would not hydrate cleanly.
 */
export function listTimeZones(): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    // Very old runtimes: the picker still offers UTC.
  }
  return zones.includes("UTC") ? zones : ["UTC", ...zones];
}

/** The browser time zone, or "UTC" when it cannot be read. Call it in the browser only. */
export function detectTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

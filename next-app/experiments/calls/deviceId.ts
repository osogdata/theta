const KEY = "theta:calls:device";
let memory: string | null = null;

/** This browser's call device id, `web-<uuid>`, made once and kept in localStorage. */
export function callDeviceId(): string {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) return stored;
  } catch {
    // Storage blocked: fall back to one id per page load.
  }
  if (!memory) {
    memory = `web-${crypto.randomUUID()}`;
    try {
      localStorage.setItem(KEY, memory);
    } catch {
      // Kept in memory only.
    }
  }
  return memory;
}

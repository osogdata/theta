/** How long `PATCH /me` makes a person wait between two name changes. */
export const NAME_CHANGE_COOLDOWN_DAYS = 30;
const DAY_MS = 86_400_000;

/** When the next name change is allowed, or `null` when it is now. */
export function nameChangeAvailableAt(changedAt: Date | null, now: Date = new Date()): Date | null {
  if (!changedAt) return null;
  const availableAt = new Date(changedAt.getTime() + NAME_CHANGE_COOLDOWN_DAYS * DAY_MS);
  return availableAt > now ? availableAt : null;
}

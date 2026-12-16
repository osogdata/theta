import type { Theme } from "../ui/theme";

/**
 * A searched word (OSO-815): one marker on every ground, a light sky fill with
 * its own dark ink, so it reads the same in a result, in someone else's bubble
 * and in your own. Bold too; under Høj kontrast also underlined, so it does not
 * rest on colour alone.
 */
export function searchMarkStyle(t: Theme) {
  return {
    backgroundColor: t.searchMark,
    color: t.searchMarkText,
    fontWeight: "700" as const,
    ...(t.contrast ? { textDecorationLine: "underline" as const } : {}),
  };
}

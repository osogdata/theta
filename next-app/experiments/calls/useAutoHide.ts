import { useCallback, useEffect, useState } from "react";
import { AUTO_HIDE_MS } from "./constants";

/**
 * The call chrome's visibility: hides `AUTO_HIDE_MS` after it was last shown,
 * only while `enabled`; a tap (`toggle`) or any key press shows it again.
 */
export function useAutoHide(enabled: boolean): { visible: boolean; toggle(): void; poke(): void } {
  const [hidden, setHidden] = useState(false);
  // Shown again at once when auto-hide switches off; each poke restarts the clock.
  const [pokes, setPokes] = useState(0);
  if (!enabled && hidden) setHidden(false);

  useEffect(() => {
    if (!enabled || hidden) return;
    const id = setTimeout(() => setHidden(true), AUTO_HIDE_MS);
    return () => clearTimeout(id);
  }, [enabled, hidden, pokes]);

  const poke = useCallback(() => {
    setHidden(false);
    setPokes((n) => n + 1);
  }, []);
  const toggle = useCallback(() => {
    setHidden((h) => !h);
    setPokes((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", poke);
    return () => window.removeEventListener("keydown", poke);
  }, [enabled, poke]);

  return { visible: !enabled || !hidden, toggle, poke };
}

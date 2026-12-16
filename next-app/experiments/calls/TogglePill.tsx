"use client";

import { useEffect, useState } from "react";
import { cn } from "@/components/ui/cn";
import { TOGGLE_PILL_MS } from "./constants";

/** "Mikrofon fra", "Kamera til" …: in over 0.35 s, held `TOGGLE_PILL_MS`, out the same way. */
export function TogglePill({ message }: { message: { id: number; text: string } | null }) {
  const [shownId, setShownId] = useState<number | null>(null);
  const [text, setText] = useState("");
  // Draw a new message: it goes in on this render, the timer below takes it out.
  if (message && message.id !== shownId) {
    setShownId(message.id);
    setText(message.text);
  }
  const [out, setOut] = useState<number | null>(null);
  useEffect(() => {
    if (shownId === null) return;
    const id = setTimeout(() => setOut(shownId), TOGGLE_PILL_MS);
    return () => clearTimeout(id);
  }, [shownId]);
  const visible = shownId !== null && out !== shownId;
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "pointer-events-none rounded-full bg-black/70 px-4 py-2 text-sm text-white",
        "motion-safe:transition motion-safe:duration-[350ms]",
        visible ? "scale-100 opacity-100" : "scale-[0.8] opacity-0",
      )}
    >
      {text}
    </div>
  );
}

"use client";

import type { ReactNode } from "react";
import { useExperiment } from "@/experiments/core";
import { useT } from "@/lib/i18n/client";
import messages from "./messages";

/**
 * The inbox line of a `call_missed` item: "📞 Mistet opkald" for the callee,
 * "📞 Ubesvaret opkald" for the caller (`mine`), whose own call it is: both
 * read the one row. `fallback` without the experiment.
 */
export function MissedCallPreview({ mine, fallback }: { mine: boolean; fallback: ReactNode }) {
  const { active } = useExperiment("calls");
  const t = useT(messages);
  if (!active) return fallback;
  return mine ? t.unansweredPreview : t.missedPreview;
}

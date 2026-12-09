"use client";

import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/unsavedChanges";

/**
 * THE SAVE BUTTON THAT FOLLOWS YOU (OSO-1493). A long form's own button sits
 * at its foot and was missed; while the form has unsaved changes, this bar
 * keeps "Fortryd" and "Gem" at the bottom of the screen.
 *
 * STICKY, NOT FIXED: it stands in the page after the form, so once you scroll
 * there it rests in its own place and covers nothing below it, and it keeps
 * the column's width on a phone and beside the side menu. In the app it sits
 * 1rem above the native dock, as `GrupperView`'s map button does. Render it
 * right after the form's card, outside any `overflow-hidden`, which would stop
 * it sticking.
 */
export function UnsavedChangesBar({
  shown,
  saving,
  error,
  onUndo,
  onSave,
}: {
  shown: boolean;
  saving: boolean;
  /** Why the last save failed, said in place of "Du har ændringer…". */
  error?: string | null;
  onUndo: () => void;
  onSave: () => void;
}) {
  const t = useT(m);
  if (!shown) return null;
  return (
    <div data-bottom-bar className="sticky bottom-0 native:bottom-[calc(var(--native-dock-space)+1rem)] z-30 mt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] native:pb-0">
      <div
        role="region"
        aria-label={t.unsaved}
        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-surface px-4 py-3 shadow-lg"
      >
        <p aria-live="polite" className={cn("min-w-0 flex-1 text-sm", error ? "text-destructive" : "text-foreground")}>
          {error || t.unsaved}
        </p>
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" onClick={onUndo} disabled={saving}>
            {t.undo}
          </Button>
          <Button onClick={onSave} disabled={saving}>
            {saving ? t.saving : t.save}
          </Button>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { ImageCropper } from "@/components/ImageCropper";
import { CoverPickDialog } from "./CoverPickDialog";
import { KreaDialog, clearKreaDraft } from "./KreaDialog";

/**
 * "SKIFT COVER", FROM THE PRESS TO THE CROPPED PICTURE: the pick step (drop a
 * picture, choose one, or go to krearummet), the cropper, and the craft room
 * between them. The caller owns the button (`open`) and what happens to the
 * cropped picture (`onCrop`); everything in between lives here, so a group's
 * cover, a profile's and an event's are changed the same way.
 */
export function CoverFlow({
  open,
  onClose,
  aspect,
  square,
  draftKey,
  cover,
  onCrop,
}: {
  /** The pick step is showing. The later steps open and close themselves. */
  open: boolean;
  onClose: () => void;
  /** The cover's width ÷ height (`lib/coverAspect`). */
  aspect: number;
  /** As on `ImageCropper`: a group's or an event's small picture. */
  square?: { name: string };
  /**
   * Whose karton, and for what (see `KreaDialog`). Without one (nobody is
   * signed in yet) krearummet is not offered.
   */
  draftKey: string | null;
  /** The cover shown now, if there is one: krearummet offers to start from it. */
  cover?: string | null;
  /**
   * The cropped picture. When the promise it returns settles well, a karton it
   * was made from is forgotten. Return `false` when the picture is only kept
   * for now (a form not yet saved): the karton then stays until the caller
   * calls `forget`, once the picture really is saved.
   */
  onCrop: (blob: Blob, squareAt: number | undefined, forget: () => void) => unknown;
}) {
  /** The picture in the cropper: a picked photo, or a finished karton. */
  const [cropping, setCropping] = useState<string | File | null>(null);
  /** Krearummet: open, and with which photo (none when entered directly). */
  const [krea, setKrea] = useState<{ photo?: string } | null>(null);
  /** The cropper's picture came from krearummet: saving it finishes the karton. */
  const fromKrea = useRef(false);

  // WHERE FOCUS GOES BACK TO. Each step closes as the next one opens, in one
  // commit, so the later dialogs find the earlier one's button already gone
  // and have nothing to return focus to (`useModalSurface`). The flow keeps
  // the button that started it instead: the last thing focused while it was
  // idle, which gets the focus back when the last step has closed.
  const active = open || cropping !== null || krea !== null;
  const trigger = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      return;
    }
    if (wasActive.current) {
      wasActive.current = false;
      const at = document.activeElement;
      if ((!at || at === document.body) && trigger.current?.isConnected) trigger.current.focus();
    }
    const note = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) trigger.current = e.target;
    };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, [active]);

  return (
    <>
      <CoverPickDialog
        open={open}
        onClose={onClose}
        onFile={(file) => {
          onClose();
          fromKrea.current = false;
          setCropping(file);
        }}
        onKrea={
          draftKey
            ? () => {
                onClose();
                setKrea({});
              }
            : undefined
        }
      />
      {cropping && (
        <ImageCropper
          key={typeof cropping === "string" ? cropping : "picked"}
          src={cropping}
          aspect={aspect}
          square={square}
          onCancel={() => setCropping(null)}
          onKrea={
            draftKey
              ? (photo) => {
                  // A finished karton back in krearummet is already on the karton: no photo to bring.
                  setKrea(fromKrea.current || !photo ? {} : { photo });
                  setCropping(null);
                }
              : undefined
          }
          onCrop={(blob, squareAt) => {
            const made = fromKrea.current;
            setCropping(null);
            void (async () => {
              try {
                const forget = () => {
                  if (made && draftKey) void clearKreaDraft(draftKey, aspect);
                };
                const kept = await onCrop(blob, squareAt, forget);
                if (kept !== false) forget();
              } catch {
                // Not saved: the caller says so, and the karton is still there to try again from.
              }
            })();
          }}
        />
      )}
      {draftKey && (
        <KreaDialog
          open={krea !== null}
          aspect={aspect}
          photo={krea?.photo}
          cover={cover}
          draftKey={draftKey}
          onClose={() => setKrea(null)}
          onUse={(file) => {
            fromKrea.current = true;
            setCropping(URL.createObjectURL(file));
          }}
        />
      )}
    </>
  );
}

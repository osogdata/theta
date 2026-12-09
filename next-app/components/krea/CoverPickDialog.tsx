"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cKrea";
import { isHeicFile } from "@/lib/heic";

/**
 * A file dropped beside a drop zone is opened by the browser in place of the
 * page, and whatever was underway is gone. While a zone is showing, a file
 * that misses it is simply not taken.
 */
export function useNoStrayDrops(showing: boolean) {
  useEffect(() => {
    if (!showing) return;
    const stop = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, [showing]);
}

/**
 * WHERE A COVER PICTURE COMES FROM: the step between "Skift forsidebillede"
 * and the cropper. A picture is dropped here or picked from the device, and
 * whoever has none that fits finds the way into krearummet at the bottom,
 * before they have to come up with a file at all.
 *
 * The caller gets the picked file (`onFile`) or the wish for the craft room
 * (`onKrea`), and closes this dialog itself in both cases.
 */
export function CoverPickDialog({
  open,
  onClose,
  onFile,
  onKrea,
}: {
  open: boolean;
  onClose: () => void;
  onFile: (file: File) => void;
  onKrea?: () => void;
}) {
  const t = useT(m);
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [notImage, setNotImage] = useState(false);
  // Entering a child of the zone fires a leave on the zone first: counted, not toggled.
  const depth = useRef(0);
  useNoStrayDrops(open);
  if (!open) return null;

  // Every way out starts the next opening clean: this component stays mounted.
  const close = () => {
    depth.current = 0;
    setOver(false);
    setNotImage(false);
    onClose();
  };

  const take = (file: File | undefined) => {
    if (!file) return;
    // An iPhone photo can come with no type at all outside Safari: known by its name (OSO-1759).
    if (!file.type.startsWith("image/") && !isHeicFile(file)) return setNotImage(true);
    setNotImage(false);
    onFile(file);
  };

  return (
    <Dialog open onClose={close} className="max-w-lg">
      <DialogHeader onClose={close}>
        <DialogTitle>{t.pickTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div
          onDragEnter={(e) => {
            e.preventDefault();
            depth.current += 1;
            setOver(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={() => {
            depth.current -= 1;
            if (depth.current <= 0) setOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            depth.current = 0;
            setOver(false);
            take(e.dataTransfer.files?.[0]);
          }}
          className={`flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors ${
            over ? "border-primary bg-primary/5" : "border-border bg-muted/40"
          }`}
        >
          <svg
            aria-hidden
            width="36"
            height="36"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-subtle-foreground"
          >
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <circle cx="8.5" cy="9.5" r="1.5" />
            <path d="m21 15-4.5-4.5L7 20" />
          </svg>
          <p className="text-sm font-medium text-foreground">{t.dropHere}</p>
          <p className="-my-1 text-xs text-subtle-foreground">{t.or}</p>
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            {t.chooseFile}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              take(f);
            }}
          />
          <p role="alert" className="min-h-[1.25rem] text-sm text-destructive">
            {notImage ? t.notImage : ""}
          </p>
        </div>
      </DialogBody>
      {onKrea && (
        <DialogFooter>
          <p className="mr-auto text-xs text-muted-foreground">
            {t.noPicture}{" "}
            <button type="button" onClick={onKrea} className="font-medium text-primary hover:underline">
              {t.open}
            </button>
          </p>
        </DialogFooter>
      )}
    </Dialog>
  );
}

"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cQr";
import { QR_INK, qrFileName } from "@/lib/qr/draw";
import { qrFor } from "@/lib/qr/encode";
import { qrPng, qrSvgBlob } from "@/lib/qr/save";
import * as download from "@/lib/saveBlob";

/**
 * AN INVITATION LINK AS A QR CODE (OSO-1543), for a poster or a post: the code
 * with the Theta mark in the middle and the two files to take away. `name`
 * (the group's name, the link's label) names the files and the picture for a
 * screen reader; it is not drawn. Mount it to open it.
 *
 * Always dark on white, in either theme: a scanner wants that contrast, and
 * what is on the screen is what the files hold. The look itself, and why it is
 * that one, is `lib/qr/draw.ts`.
 */
export function QrDialog({
  url,
  name,
  title,
  help,
  children,
  onClose,
}: {
  url: string;
  name?: string | null;
  /** In place of "QR-kode til linket" and its poster help, for a link that is no invitation (your profile). */
  title?: string;
  help?: string;
  /** Drawn above the code: Del din profil's link, Kopiér and Del. */
  children?: ReactNode;
  onClose: () => void;
}) {
  const t = useT(m);
  const drawing = useMemo(() => qrFor(url), [url]);
  const [failed, setFailed] = useState(false);
  const file = qrFileName(name);

  const savePng = async () => {
    setFailed(false);
    try {
      download.saveBlob(await qrPng(drawing), `${file}.png`);
    } catch {
      setFailed(true);
    }
  };

  return (
    <Dialog open onClose={onClose} className="max-w-sm">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{title ?? t.title}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-3">
        {children}
        <p className="text-sm text-muted-foreground">{help ?? t.help}</p>
        <svg
          role="img"
          aria-label={t.alt(name?.trim() ?? "")}
          viewBox={`${drawing.x} ${drawing.y} ${drawing.width} ${drawing.height}`}
          className="block w-full h-auto rounded-lg border border-border bg-white"
          fill={QR_INK}
        >
          <path shapeRendering="crispEdges" d={drawing.modules} />
          <path fillRule="evenodd" transform={drawing.markTransform} d={drawing.mark} />
        </svg>
        <div className="flex gap-2">
          <Button type="button" className="flex-1" onClick={() => void savePng()}>
            {t.downloadPng}
          </Button>
          <Button type="button" variant="outline" className="flex-1" onClick={() => download.saveBlob(qrSvgBlob(drawing), `${file}.svg`)}>
            {t.downloadSvg}
          </Button>
        </div>
        <p className="text-xs text-subtle-foreground">{t.formats}</p>
        {failed && <p role="alert" className="text-xs text-destructive">{t.couldNotSave}</p>}
      </DialogBody>
    </Dialog>
  );
}

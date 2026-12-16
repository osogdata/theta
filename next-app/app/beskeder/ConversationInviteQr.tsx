"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmInvite";
import qr from "@/lib/i18n/messages/cQr";
import { QR_INK, qrFileName } from "@/lib/qr/draw";
import { qrFor } from "@/lib/qr/encode";
import { qrPng } from "@/lib/qr/save";
import { saveBlob } from "@/lib/saveBlob";

/**
 * THE INVITATION LINK'S QR CODE, RIGHT UNDER THE LINK (OSO-1713, Niels
 * 2026-12-06): there to scan off the screen without a press, with "Hent
 * QR-kode" for the PNG. The look is `QrDialog`'s (`lib/qr/draw.ts`): dark on
 * white in either theme, the Theta mark in the middle.
 *
 * As wide as the column, up to 16rem, so it scans from across a table (Niels).
 * The dialog's body scrolls on a short phone. Only ever given a
 * URL that is live: `ConversationInviteLink` draws it where it shows the URL.
 */
export function ConversationInviteQr({ url, name }: { url: string; name: string }) {
  const t = useT(m);
  const tq = useT(qr);
  const drawing = useMemo(() => qrFor(url), [url]);
  const [failed, setFailed] = useState(false);

  const save = async () => {
    setFailed(false);
    try {
      saveBlob(await qrPng(drawing), `${qrFileName(name)}.png`);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="flex flex-col items-center gap-1">
      <svg
        role="img"
        aria-label={tq.alt(name.trim())}
        viewBox={`${drawing.x} ${drawing.y} ${drawing.width} ${drawing.height}`}
        className="block aspect-square w-full max-w-64 rounded-lg border border-border bg-white"
        fill={QR_INK}
      >
        <path shapeRendering="crispEdges" d={drawing.modules} />
        <path fillRule="evenodd" transform={drawing.markTransform} d={drawing.mark} />
      </svg>
      <Button type="button" variant="ghost" size="sm" onClick={() => void save()}>
        {t.downloadQr}
      </Button>
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {tq.couldNotSave}
        </p>
      )}
    </div>
  );
}

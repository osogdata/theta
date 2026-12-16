"use client";

import { useRef, useState } from "react";
import type { Group } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { ImageCropper, croppedFile } from "@/components/ImageCropper";
import { COVER_ASPECT, COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { useUpdateGroup } from "@/lib/hooks/useGroups";
import { useUpload } from "@/lib/hooks/useUpload";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";

/**
 * Changing a group's cover from channel mode, where the cover is not drawn:
 * the admin still owns what everybody in the normal layout sees, so the
 * sidebar's "…" menu opens this — the current cover, and the same upload +
 * crop + PATCH the group page's "Skift cover" does.
 */
export function CoverDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useT(m);
  const inputRef = useRef<HTMLInputElement>(null);
  const [cropperImage, setCropperImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const upload = useUpload();
  const updateGroup = useUpdateGroup(group.slug);
  const saving = upload.isPending || updateGroup.isPending;

  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) setCropperImage(URL.createObjectURL(file));
  };

  const save = async (blob: Blob, squareAt?: number) => {
    setCropperImage(null);
    setFailed(false);
    try {
      const result = await upload.mutateAsync({ file: croppedFile(blob, "cover"), scope: { type: "cover", id: group.id }, squareAt });
      await updateGroup.mutateAsync({ coverImageUploadId: result.id });
    } catch {
      setFailed(true);
    }
  };

  return (
    <Dialog open onClose={onClose} className="max-w-lg">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.coverTitle(group.name)}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-3">
        <div className={`${COVER_ASPECT_CLASS} overflow-hidden rounded-lg border border-border`}>
          {group.coverImageUrl ? (
            <img src={group.coverImageUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="h-full w-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400" />
          )}
        </div>
        <p className="text-sm text-muted-foreground">{t.coverHint}</p>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t.coverFailed}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="button" size="sm" disabled={saving} onClick={() => inputRef.current?.click()}>
            {saving ? t.coverSaving : t.coverChoose}
          </Button>
          <Input ref={inputRef} type="file" accept="image/*" onChange={pick} hidden />
        </div>
      </DialogBody>
      {/* Inside the panel: the dialog's focus trap then
          counts the crop buttons as inside, and the cropper spends Escape. */}
      {cropperImage && (
        <ImageCropper
          src={cropperImage}
          aspect={COVER_ASPECT}
          square={{ name: group.name }}
          onCrop={(blob, squareAt) => void save(blob, squareAt)}
          onCancel={() => setCropperImage(null)}
        />
      )}
    </Dialog>
  );
}

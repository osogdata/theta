"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { deleteAccount } from "@/lib/api/session";
import { useAccountDeletionPreview } from "@/lib/hooks/useAccountDeletionPreview";
import { Dialog, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "./ui/Dialog";
import { AccountCodeField } from "./AccountCodeField";
import { PasswordInput } from "./ui/PasswordInput";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Checkbox";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cDelete";
import { Loader } from "./ui/Loading";

/**
 * "Slet konto" — OSO-692. Immediate and final, so the dialog says exactly
 * what goes (from `GET /me/deletion-preview`), refuses up front when the
 * member is the last site admin, and asks for the password the server will
 * check anyway. A real dialog rather than `window.confirm`, which the mobile
 * WebView does not show.
 *
 * The groups the member is the only admin of go WITH the account, so they are
 * named, each linking to the group where another admin can be chosen
 * instead, and the delete waits for a tick that says "those too". The tick is
 * for the list as drawn: if a refused delete (a group became theirs alone
 * meanwhile) reloads a different list, it has to be given again.
 *
 * THE BUTTON IS NOT DISABLED FOR WHAT IS MISSING. A greyed-out button says
 * nothing about why, and cannot be focused, so a keyboard or screen-reader
 * user never learns it. Pressed early, it names the missing tick or proof
 * under its field and moves focus there; it is disabled only while the
 * preview loads or the deletion runs.
 *
 * An account with NO password (`Me.hasPassword` false, OSO-1081: an event
 * sign-up's) confirms with a code mailed to its own address instead
 * (`AccountCodeField`), then the same delete button.
 */
export function DeleteAccountDialog({
  hasPassword,
  email,
  onClose,
}: {
  hasPassword: boolean;
  email: string;
  onClose: () => void;
}) {
  const t = useT(m);
  const router = useRouter();
  const queryClient = useQueryClient();
  const preview = useAccountDeletionPreview();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const [confirmedGroups, setConfirmedGroups] = useState<string | null>(null);
  const [missing, setMissing] = useState<"groups" | "proof" | null>(null);
  const groupsBox = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);

  const data = preview.data;
  const blocked = !!data?.lastSiteAdmin;
  const groups = data?.soleAdminGroups ?? [];
  const groupsKey = groups.map((g) => g.id).join(",");
  const groupsConfirmed = groups.length === 0 || confirmedGroups === groupsKey;
  const proof = hasPassword ? password : code.trim();

  const remove = useMutation({
    mutationFn: () =>
      deleteAccount(
        {
          ...(hasPassword ? { currentPassword: password } : { emailCode: code.trim() }),
          ...(groups.length > 0 && { deleteGroupIds: groups.map((g) => g.id) }),
        },
        queryClient,
      ),
    onSuccess: () => {
      router.replace("/");
      router.refresh();
    },
    // A group became the member's alone after the list was drawn: show the new one.
    onError: (e) => {
      if (isThetaError(e, "lastAdmin")) void preview.refetch();
    },
  });

  const ready = !!data && !blocked && !remove.isPending;
  // Shown only while still true, so ticking the box or typing clears it.
  const groupsMissing = missing === "groups" && !groupsConfirmed;
  const proofMissing = missing === "proof" && proof.length === 0;

  const submit = () => {
    if (!groupsConfirmed) {
      setMissing("groups");
      groupsBox.current?.focus();
    } else if (proof.length === 0) {
      setMissing("proof");
      passwordField.current?.focus();
    } else {
      setMissing(null);
      remove.mutate();
    }
  };

  const error = remove.error;
  const errorMessage = !error
    ? null
    : isThetaError(error, "validationFailed")
      ? (error.fields.find((f) => f.path.includes(hasPassword ? "currentPassword" : "emailCode"))
          ?.message ?? (hasPassword ? t.checkPassword : t.checkCode))
      : isThetaError(error)
        ? error.message
        : t.deleteFailed;

  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.title}</DialogTitle>
      </DialogHeader>

      <DialogBody className="space-y-4 text-sm text-foreground">
        {preview.isLoading && <Loader fill={false} className="py-6" />}
        {preview.isError && (
          <p className="text-destructive">{t.loadFailed}</p>
        )}

        {data && blocked && (
          <div className="px-4 py-3 rounded-control bg-destructive-muted border border-destructive/30 text-destructive-muted-foreground space-y-2">
            <p className="font-medium">{t.blocked}</p>
            <p>{t.lastSiteAdmin}</p>
          </div>
        )}

        {data && !blocked && (
          <>
            <p className="font-medium">
              {t.immediate}
            </p>
            <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
              <li>
                {t.postsAndMessages(data.posts, data.messages)}
              </li>
              <li>
                {t.documentsAndEvents(data.documents, data.events)}
              </li>
              <li>{t.filesRemoved}</li>
            </ul>
            {groups.length > 0 && (
              <>
                <div className="px-4 py-3 rounded-control bg-destructive-muted border border-destructive/30 text-destructive-muted-foreground space-y-2">
                  <p className="font-medium">{t.groupsDeleted(groups.length)}</p>
                  <p>{t.soleAdminDeleted}</p>
                  <ul className="list-disc pl-5">
                    {groups.map((g) => (
                      <li key={g.id}>
                        <Link href={`/grupper/${g.slug}`} className="underline">
                          {g.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <Checkbox
                    ref={groupsBox}
                    label={t.confirmGroupsDeleted(groups.length)}
                    checked={groupsConfirmed}
                    onChange={(e) => setConfirmedGroups(e.target.checked ? groupsKey : null)}
                    aria-invalid={groupsMissing || undefined}
                    aria-describedby={groupsMissing ? "delete-account-groups-missing" : undefined}
                  />
                  {groupsMissing && (
                    <p id="delete-account-groups-missing" role="alert" className="mt-1 text-destructive">
                      {t.confirmGroupsFirst(groups.length)}
                    </p>
                  )}
                </div>
              </>
            )}
            {hasPassword ? (
              <div>
                <label
                  htmlFor="delete-account-password"
                  className="block text-sm font-medium text-foreground mb-1"
                >
                  {t.confirmPassword}
                </label>
                <PasswordInput
                  ref={passwordField}
                  id="delete-account-password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={proofMissing || undefined}
                  aria-describedby={proofMissing ? "delete-account-proof-missing" : undefined}
                />
                {proofMissing && (
                  <p id="delete-account-proof-missing" role="alert" className="mt-1 text-destructive">
                    {t.enterPassword}
                  </p>
                )}
              </div>
            ) : (
              <AccountCodeField
                id="delete-account-code"
                email={email}
                intro={t.codeIntro(email)}
                value={code}
                onChange={setCode}
                // A new code makes the old one's "wrong code" old news.
                onSent={() => remove.reset()}
              />
            )}
            {!hasPassword && proofMissing && (
              <p role="alert" className="text-destructive">
                {t.enterCode}
              </p>
            )}
          </>
        )}

        {errorMessage && <p className="text-destructive">{errorMessage}</p>}
      </DialogBody>

      {/* "Annullér" is the ✕; a blocked deletion has nothing left to press. */}
      {!blocked && (
        <DialogFooter>
          <Button variant="destructive" onClick={submit} disabled={!ready}>
            {remove.isPending ? t.deleting : t.deleteMyAccount}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}

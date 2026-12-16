"use client";

import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/adultCheckbox";
import { Checkbox } from "./ui/Checkbox";

/**
 * "Jeg er fyldt 18 år", required on every form that makes an account. A form
 * that validates natively gets `required`'s own message; one with `noValidate`
 * checks `checked` itself and passes `error`. The form sends
 * `confirmedAdult: true` with the sign-up; nothing of it is stored.
 */
export function AdultCheckbox({
  checked,
  onChange,
  id,
  error,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  id?: string;
  error?: string | undefined;
}) {
  const t = useT(m);
  const errorId = id ? `${id}-error` : undefined;
  return (
    <div>
      <Checkbox
        id={id}
        required
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        label={t.label}
        description={t.help}
        {...(error ? { "aria-invalid": true, "aria-errormessage": errorId } : {})}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

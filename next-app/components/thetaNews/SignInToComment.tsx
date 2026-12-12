"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { loginHref } from "@/lib/loginHref";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import common from "@/lib/i18n/messages/common";

/**
 * "Log ind for at læse og skrive kommentarer" under a Nyt post for a
 * signed-out reader (OSO-2326), who gets the post but not its comments.
 * `SignInToSee`'s link, back to this page. Closed comments can only be read.
 */
export function SignInToComment({ readOnly = false }: { readOnly?: boolean }) {
  const pathname = usePathname();
  const t = useT(m);
  const tc = useT(common);
  return (
    <p className="mx-gutter border-t border-border py-3 text-sm text-muted-foreground">
      <Link href={loginHref(pathname)} className="font-medium text-primary hover:underline">
        {tc.signIn}
      </Link>{" "}
      {readOnly ? t.signInToRead : t.signInToComment}
    </p>
  );
}

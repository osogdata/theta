"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "./Button";

/**
 * A `<Link>` drawn as the site's button, for server components. `Button
 * asChild` itself must stay in a client component: past the first ~3 KB of
 * a page's RSC payload, React streams a server component's element child as
 * a lazy reference, and `Children.only` throws on it (/om answered 500).
 */
export function ButtonLink({
  href,
  variant,
  className,
  children,
}: {
  href: string;
  variant?: ButtonProps["variant"];
  className?: string;
  children: ReactNode;
}) {
  return (
    <Button asChild variant={variant} className={className}>
      <Link href={href}>{children}</Link>
    </Button>
  );
}

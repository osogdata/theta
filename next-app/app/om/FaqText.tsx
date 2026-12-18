import Link from "next/link";
import type { ReactNode } from "react";

const LINK = "font-medium text-primary underline underline-offset-2 hover:text-primary-hover";

/**
 * AN FAQ ANSWER, FROM ITS LITTLE MARKDOWN (as an admin writes it in Redigér): a paragraph per blank
 * line, `- ` and `1. ` lists, a `## ` subheading, and `**bold**`, `*italic*`
 * and `[text](href)` inside a line, `->` as an arrow (Profil → Indstillinger).
 * Only what the answers use; a full
 * markdown parser would be a dependency for nine shapes.
 */
export function FaqText({ text }: { text: string }) {
  return (
    <div className="space-y-3">
      {text.split("\n\n").map((block, i) => {
        const lines = block.split("\n");
        if (lines.every((l) => l.startsWith("- "))) {
          return (
            <ul key={i} className="list-disc space-y-1 pl-5">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.slice(2))}</li>
              ))}
            </ul>
          );
        }
        if (lines.every((l) => /^\d+\. /.test(l))) {
          return (
            <ol key={i} className="list-decimal space-y-1 pl-5">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\d+\. /, ""))}</li>
              ))}
            </ol>
          );
        }
        if (block.startsWith("## ")) {
          return (
            <h5 key={i} className="pt-1 font-semibold text-foreground">
              {inline(block.slice(3))}
            </h5>
          );
        }
        return <p key={i}>{inline(block)}</p>;
      })}
    </div>
  );
}

/** `**bold**`, `*italic*` and `[text](href)`, in the order they come. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\*\*(.+?)\*\*|\*(.+?)\*|\[(.+?)\]\((.+?)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push(arrows(text.slice(last, at)));
    const key = out.length;
    if (match[1] !== undefined) out.push(<strong key={key} className="font-semibold text-foreground">{inline(match[1])}</strong>);
    else if (match[2] !== undefined) out.push(<em key={key}>{inline(match[2])}</em>);
    else out.push(<FaqLink key={key} href={match[4]}>{match[3]}</FaqLink>);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(arrows(text.slice(last)));
  return out;
}

/** `->` as an arrow, with one space either side. */
const arrows = (text: string) => text.replace(/\s*->\s*/g, " → ");

/** Theta's own pages through the router (and so a Native screen in the app); the rest as plain links. */
function FaqLink({ href, children }: { href: string; children: ReactNode }) {
  if (href.startsWith("/")) {
    return (
      <Link href={href} className={LINK}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} className={LINK} {...(href.startsWith("http") ? { rel: "noopener noreferrer" } : {})}>
      {children}
    </a>
  );
}

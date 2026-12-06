import { ButtonLink } from "@/components/ui/ButtonLink";
import { Card } from "@/components/ui/Card";
import { getT } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/errorPages";

/**
 * An unknown address, or a page's own `notFound()` (OSO-1205): one card inside
 * the normal frame, header and menu kept, drawn like "Opslaget findes ikke"
 * (SinglePostClient). Without it Next showed its own English page.
 */
export default async function NotFound() {
  const t = await getT(m);
  return (
    <div className="max-w-2xl mx-auto p-4">
      {/* Its own tab title, as its heading (WCAG 2.4.2 and 2.4.6); React puts it in the head. */}
      <title>{`${t.notFoundTitle} | Theta`}</title>
      <Card className="p-8 text-center space-y-4">
        <h1 className="text-lg font-semibold text-foreground">{t.notFoundTitle}</h1>
        <p className="text-sm text-muted-foreground">{t.notFoundBody}</p>
        <ButtonLink href="/">{t.home}</ButtonLink>
      </Card>
    </div>
  );
}

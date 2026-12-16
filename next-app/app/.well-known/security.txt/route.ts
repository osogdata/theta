import { securityTxt } from "@/lib/securityTxt";

/** Where to report a security problem (RFC 9116, lib/securityTxt.ts). */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response(securityTxt(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

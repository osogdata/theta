"use client";

import { useT } from "@/lib/i18n/client";
import { CallLayer, CircleAvatar, type CallPeer } from "./CallLayer";
import { MicOffIcon } from "./icons";
import messages from "./messages";

export interface Participant extends CallPeer {
  id: number;
  muted: boolean;
}

/**
 * Who is in the call (§7.5): a sheet half the viewport tall (up to 2/3), at
 * the bottom on a phone and centred on a desktop. It is drawn on the call's own
 * layer: the site's `Drawer` and `Dialog` sit below a call (`z-[150]`/`z-50`).
 */
export function ParticipantSheet({ people, onClose }: { people: Participant[]; onClose(): void }) {
  const t = useT(messages);
  return (
    <CallLayer label={t.participants} onClose={onClose} className="flex items-end justify-center bg-black/40 sm:items-center">
      <div className="flex min-h-[50dvh] max-h-[66dvh] w-full max-w-lg flex-col rounded-t-2xl bg-surface text-foreground shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between px-4 py-3">
          <h2 className="text-base font-semibold">{t.participants}</h2>
          <button type="button" onClick={onClose} className="rounded-full px-3 py-1 text-sm font-semibold active:opacity-60">
            {t.done}
          </button>
        </div>
        <h3 className="px-4 pb-1 text-xs font-semibold uppercase text-muted-foreground">{t.inCallCount(people.length)}</h3>
        <ul className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {people.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2">
              <CircleAvatar peer={p} size={36} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {p.muted ? <MicOffIcon width={18} height={18} className="text-muted-foreground" /> : null}
            </li>
          ))}
        </ul>
      </div>
    </CallLayer>
  );
}

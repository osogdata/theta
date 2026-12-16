"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import {
  useCreateGroupBot,
  useGroupBot,
  useGroupBotTraces,
  useSetGroupBotEnabled,
  useUpdateGroupBot,
} from "@/lib/hooks/useGroupBot";
import { Input } from "@/components/ui/Input";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { BotBadge } from "@/components/BotBadge";
import { BotTranscript } from "@/components/BotTranscript";
import { TimeAgo } from "@/components/TimeAgo";
import { Switch } from "@/components/ui/Switch";
import { Card } from "@/components/ui/Card";
import { AdminPageTitle } from "@/components/GroupAdminFrame";
import { BotIntro } from "@/components/BotIntro";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin2";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { Field } from "@/components/ui/Field";

/**
 * ============================================================================
 * A GROUP'S BOT — create/edit/enable/disable, plus a crude trace viewer
 * ============================================================================
 *
 * Two independent pieces on one page: the persona form (create when
 * unconfigured, edit once it exists — same shape as `indstillinger/page.tsx`,
 * seeded once per group id so a background refetch cannot wipe an admin's
 * unsaved typing) and, once configured, a raw dump of the bot's recent reply
 * attempts.
 *
 * THE TRACE VIEWER IS NOT LIVE. This platform has no real-time push
 * mechanism (no SSE, no WebSocket, no LISTEN/NOTIFY) and the reply job runs
 * in a separate worker process — streaming its tool calls to this page as
 * they happen would be a real feature, not a page addition. This is the
 * after-the-fact version: reload to see anything new.
 *
 * WHAT THIS PAGE IS FOR, NOW THAT EVERY BOT REPLY CARRIES ITS OWN
 * TRANSCRIPT (`BotTranscriptButton`, open to any member who can read the
 * reply): the attempts you cannot reach from a reply. Recent ones in one
 * place, in order, including the failures — which is an admin's question,
 * not a reader's, and why the list stays on the admin page while the
 * per-reply modal is the one everybody gets. Both render through
 * `BotTranscript`.
 */
export function BotBody({ slug }: { slug: string }) {
  const t = useT(m);
  const { data: group, isLoading: groupLoading } = useV1Group(slug);
  const { data: bot, isLoading: botLoading, isError: botUnavailable } = useGroupBot(slug);
  const router = useRouter();
  useTitle(group ? t.botTitle(group.name) : undefined);

  const isAdmin = group?.can.administer ?? false;

  const [name, setName] = useState("");
  const [persona, setPersona] = useState("");
  const [seededBotUserId, setSeededBotUserId] = useState<number | null>(null);
  if (bot?.user && seededBotUserId !== bot.user.id) {
    setSeededBotUserId(bot.user.id);
    setName(bot.user.name ?? "");
    setPersona(bot.persona ?? "");
  }

  const createMutation = useCreateGroupBot(slug);
  const updateMutation = useUpdateGroupBot(slug);
  const enabledMutation = useSetGroupBotEnabled(slug);

  const [tracesOpen, setTracesOpen] = useState(false);
  const tracesId = useId();
  const statusId = useId();
  const { data: traces, isLoading: tracesLoading } = useGroupBotTraces(slug, tracesOpen);

  // The page comes whole, with its bot; until then nothing, then the loader.
  const arrival = useLoadGate(!groupLoading && !botLoading && !!group, { once: true });
  const traceGate = useLoadGate(!tracesLoading);
  // Until the bot has answered: the page's title, and under it nothing for a
  // second, then the loader (2026-10-23).
  if (groupLoading || botLoading || !group || !arrival.show) {
    return (
      <div className="space-y-4">
        <AdminPageTitle title={t.groupBot} />
        <BotIntro />
        <Loader />
      </div>
    );
  }
  /**
   * TWO WAYS THIS PAGE DOES NOT EXIST, and they leave the same way.
   *
   * The viewer does not administer the group — the ordinary admin-page guard,
   * shared with every sibling here. Or the group is not in the group-bots
   * experiment, which `GET /groups/{ref}/bot` answers with a 404 and no body.
   * That second case used to fall straight through: `bot` was `undefined`, so
   * `bot?.configured` was falsy, so the page rendered its create form and
   * "Opret bot" failed with a bare "Kunne ikke gemme" over a route that will
   * never accept it. The sidebar no longer offers the link
   * (`useBotNavAvailable`), and a typed-in URL lands here.
   */
  if (!isAdmin || botUnavailable) {
    router.replace(`/grupper/${slug}`);
    return null;
  }

  const saving = createMutation.isPending || updateMutation.isPending;

  function handleSave() {
    if (!bot?.configured) {
      createMutation.mutate({ name: name.trim(), persona });
    } else {
      const data: { name?: string; persona?: string } = {};
      if (name.trim() !== (bot.user?.name ?? "")) data.name = name.trim();
      if (persona !== (bot.persona ?? "")) data.persona = persona;
      if (Object.keys(data).length > 0) updateMutation.mutate(data);
    }
  }

  return (
    <div className="space-y-4">
      <AdminPageTitle title={t.groupBot} />
      <BotIntro />
      <div className={`space-y-6${arrival.fade ? " animate-arrive" : ""}`}>
        <Card className="overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              {bot?.user && <Avatar url={bot.user.avatar.medium} name={bot.user.name ?? t.bot} size="sm" />}
              <div className="min-w-0">
                {bot?.user && (
                  <p className="font-semibold text-foreground flex items-center gap-2">
                    {bot.user.name}
                    <BotBadge />
                  </p>
                )}
                <p id={statusId} className="text-xs text-muted-foreground">
                  {bot?.configured
                    ? bot.enabled
                      ? t.botOn
                      : t.botOff
                    : t.noBotYet}
                </p>
              </div>
            </div>
            {bot?.configured && (
              <Switch
                checked={bot.enabled}
                onChange={() => enabledMutation.mutate(!bot.enabled)}
                disabled={enabledMutation.isPending}
                aria-label={t.botRepliesSwitch}
                aria-describedby={statusId}
              />
            )}
          </div>

          <div className="p-4 space-y-4">
            <Field label={t.botName}>
              {(input) => (
                <Input
                  {...input}
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t.botNamePlaceholder}
                  className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                />
              )}
            </Field>

            <Field label={t.persona}>
              {(input) => (
                <textarea
                  {...input}
                  value={persona}
                  onChange={(e) => setPersona(e.target.value)}
                  rows={6}
                  placeholder={t.personaPlaceholder}
                  className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-vertical"
                />
              )}
            </Field>

            <div className="pt-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || name.trim() === ""}
                className={`w-full rounded-lg bg-primary-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
              >
                {saving ? t.saving : bot?.configured ? t.saveChanges : t.createBot}
              </button>
              {(createMutation.isSuccess || updateMutation.isSuccess) && (
                <p className="mt-2 text-center">
                  <Badge tone="success">✓ {t.saved}</Badge>
                </p>
              )}
              {(createMutation.isError || updateMutation.isError) && (
                <p className="text-sm text-destructive mt-2 text-center">
                  {t.couldNotSave}
                </p>
              )}
            </div>
          </div>
        </Card>

        {/*
          WHAT THE BOT CAN REACH FOR. Listed from the API rather than written out
          here, so a tool that is added or retired shows up correctly without
          anyone remembering to edit this page — a list that quietly describes a
          capability the bot no longer has is worse than no list.

          Shown even before a bot exists: "what could one do here" is the
          question an admin deciding whether to create one is asking. The
          `description` under each label is the text the MODEL is given,
          verbatim, because that string is the answer to "why did it do that".
        */}
        {(bot?.tools?.length ?? 0) > 0 && (
          <Card className="overflow-hidden">
            <div className="p-4 border-b border-border">
              <h2 className="font-bold text-foreground text-base">{t.tools}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t.toolsHelp}
              </p>
            </div>
            <ul className="divide-y divide-border">
              {bot!.tools.map((tool) => (
                <li key={tool.name} className="p-4">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-sm font-medium text-foreground">{tool.label}</span>
                    <code className="text-[0.6875rem] text-subtle-foreground font-mono">
                      {tool.name}
                    </code>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">{tool.description}</p>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {bot?.configured && (
          <Card className="overflow-hidden">
            {/* The button inside the heading, not the heading inside the button: a
                button's content is not read as a heading (WCAG 1.3.1). Named by
                the title alone, so the heading is too; the help line is its description. */}
            <h2>
              <button
                type="button"
                onClick={() => setTracesOpen((v) => !v)}
                aria-expanded={tracesOpen}
                aria-labelledby={`${tracesId}-traces`}
                aria-describedby={`${tracesId}-traces-help`}
                className="w-full p-4 flex items-center justify-between gap-4 hover:bg-surface-2 transition-colors"
              >
                <span className="block text-left">
                  <span id={`${tracesId}-traces`} className="block font-bold text-foreground text-base">
                    {t.recentAttempts}
                  </span>
                  <span id={`${tracesId}-traces-help`} className="block text-xs text-muted-foreground mt-0.5">
                    {t.recentAttemptsHelp}
                  </span>
                </span>
                <span
                  aria-hidden
                  className="shrink-0 text-subtle-foreground"
                  style={{ transform: tracesOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </span>
              </button>
            </h2>

            {tracesOpen && (
              <div className="border-t border-border divide-y divide-border">
                {!traceGate.show && <Loader fill={false} className="px-4" />}
                {traceGate.show && traces?.length === 0 && (
                  <p className="p-4 text-sm text-muted-foreground">
                    {t.noAttemptsYet}
                  </p>
                )}
                {traceGate.show && traces?.map((trace) => (
                  <TraceRow key={trace.id} trace={trace} />
                ))}
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function TraceRow({
  trace,
}: {
  trace: { id: number; kind: string; succeeded: boolean; createdAt: string; transcript: unknown };
}) {
  const t = useT(m);
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="p-3">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 text-left"
      >
        <Badge
          tone={trace.succeeded ? "success" : "destructive"}
          className="shrink-0 px-1.5 text-[0.625rem] leading-none"
        >
          {trace.succeeded ? t.traceOk : t.traceFailed}
        </Badge>
        <span className="text-xs text-muted-foreground shrink-0">{trace.kind}</span>
        <span className="flex-1" />
        <TimeAgo date={trace.createdAt} />
      </button>
      {expanded && (
        <div className="mt-2 bg-surface-2 rounded-lg p-3 max-h-96 overflow-y-auto">
          <BotTranscript transcript={trace.transcript} />
        </div>
      )}
    </div>
  );
}

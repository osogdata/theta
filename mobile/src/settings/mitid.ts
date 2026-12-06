import * as Sentry from "@sentry/react-native";
import { useQueryClient } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";

import { useAuthMaybe, type Me } from "../auth/AuthProvider";
import { errorCode } from "../auth/http";
import { MITID_FLOW, readStored, writeStored } from "../cache";
import { FEED_PROMPTS_KEY } from "../cachePolicy";
import { FIXTURES } from "../config";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/mitid";
import profileMessages from "../i18n/messages/profile";
import verificationMessages from "../i18n/messages/verification";
import dmMessages from "../i18n/messages/dm";
import { closeVerificationSheet } from "../verification/gate";
import { profileKey } from "../profile/hooks";
import { MITID_RETURN, mitidLink } from "../shell/routes";
import { useToast } from "../ui/Toast";
import common from "../i18n/messages/common";
import { mitidFailure, mitidRefusal, mitidReturn, type MitidFlowRecord, type MitidMessage } from "./logic";

/**
 * MITID IN A NATIVE AUTH SESSION (OSO-846). MitID refuses to run in an
 * embedded WebView, so the app does not open the web's /verificer: it asks
 * the backend for an authorize URL, opens it in the system's auth session
 * (ASWebAuthenticationSession on iOS, a Custom Tab on Android), and Idura
 * redirects to the web's /verificer, which hands `?code&state` on to
 * `theta://verificer`. The code goes to the backend, which exchanges it and
 * binds the identity.
 *
 * ONE RECORD, ONE OUTCOME PER STATE. Starting replaces the flow record (in
 * memory, and on disk until a link is taken, so it survives a cold start).
 * Every return link — the session's result, Android's Linking, the link that
 * launched the app — goes through `handleReturn`: the first link for the
 * record's state makes the outcome and keeps it on the record; any later one
 * gets the same promise; a link for no live record is ignored. ONE place shows
 * an outcome: the running `start` (its own record's), else `take`.
 *
 * The shell owns the flow (`useMitidFlow`) and hands `start` to the buttons; a
 * page's own MitID button is taken over (routes.ts `takeOverPattern`,
 * TabWebView). Closing the session, or Afbryd inside MitID, is the member's
 * own choice: no message, no report.
 *
 * A MITID THAT VERIFIES ANOTHER ACCOUNT (OSO-1606) comes back as an offer: a
 * masked address of that account and a token. The member is asked, and a yes
 * moves the verification here (`move`); the outcome is shown as any other.
 */
type Takeover = { maskedEmail: string; token: string };
type Outcome = "verified" | "cancelled" | "unavailable" | { failed: MitidMessage } | { takeover: Takeover };
/** A flow started by a page's MitID button: its path (the fallback), and its WebView's reload. */
type WebStart = { path: string; reload: () => void };
type Flow = MitidFlowRecord & { web?: WebStart; outcome?: Promise<Outcome> };

type Completed = {
  joins: { group: { name: string }; status: "active" | "pending" }[];
  createdGroups: { name: string }[];
  /** OSO-1713: the group conversations whose invite link was followed. Not from a server before it. */
  conversationJoins?: { conversation: { id: number; name: string | null } }[];
};
/** What the last completed flow ran, until its outcome is shown. */
let completed: Completed | null = null;

/** The toast after verifying when something kept was run: the new group, the memberships, or the request now sent. */
function completedLine(done: Completed | null, tv: (typeof verificationMessages)["da"], unnamedChat: string): string | null {
  if (!done) return null;
  // First: the conversation is where the person lands (`show`).
  const chat = done.conversationJoins?.[0];
  if (chat) return tv.joinedConversationToast(chat.conversation.name ?? unnamedChat);
  if (done.createdGroups[0]) return tv.createdToast(done.createdGroups[0].name);
  const joined = done.joins.filter((j) => j.status === "active");
  if (joined.length > 1) return tv.joinedManyToast(joined.length);
  if (joined[0]) return tv.joinedToast(joined[0].group.name);
  return done.joins[0] ? tv.pendingToast(done.joins[0].group.name) : null;
}

let record: Flow | null | undefined; // undefined: not read from disk yet
const getRecord = () => (record === undefined ? (record = readStored<Flow>(MITID_FLOW)) : record);
/** On disk only while no link was taken: a taken flow's later links are memory's to answer. */
const setRecord = (r: Flow | null) => {
  record = r;
  writeStored(MITID_FLOW, r && !r.outcome ? { state: r.state, userId: r.userId, startedAt: r.startedAt } : null);
};

export function useMitidFlow(me: Me | null, openWeb: (path: string) => void, openPath: (path: string) => void): { busy: boolean; start: (web?: WebStart) => Promise<void> } {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const tp = useT(profileMessages);
  const tv = useT(verificationMessages);
  const tdm = useT(dmMessages);
  const tc = useT(common);
  const refreshMe = useAuthMaybe()?.refreshMe;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const meId = me?.id;

  // Signed out, the shell unmounts: the next read of the record is the disk's, which forgetEverything emptied.
  useEffect(() => () => void (record = undefined), []);

  const reread = useCallback(() => {
    // Whatever the answer: a 201 lost on the way must not leave the screens saying "not verified".
    void qc.invalidateQueries({ queryKey: profileKey(meId!) });
    void qc.invalidateQueries({ queryKey: [FEED_PROMPTS_KEY, "profile"] });
    // `/me` says verified now, not at the next poll: the gate opens and the sheet goes (VerificationSheet).
    void refreshMe?.();
  }, [qc, meId, refreshMe]);

  /** The outcome for a return link, or null when it is not ours. `fromSession`: the session's own answer is always one. */
  const handleReturn = useCallback(
    (url: string, fromSession: boolean): { outcome: Promise<Outcome>; created: boolean; web?: WebStart } | null => {
      const back = mitidReturn(url);
      const rec = getRecord();
      // Idura's error without a state belongs to the live flow — running, or Android's kept one after `dismiss`.
      const state = back.state ?? ("reason" in back ? rec?.state : undefined);
      if (rec?.outcome && rec.state === state) return { outcome: rec.outcome, created: false, web: rec.web };
      const refused = mitidRefusal(rec, state, meId, Date.now());
      if (refused) return fromSession ? { outcome: Promise.resolve(failed(refused)), created: true } : null;
      const outcome =
        "reason" in back
          ? Promise.resolve(failed(back.reason, back.detail))
          : exchangeOnceMore(() => api.completeMitidAppFlow(back.code, back.state)).then(
              (res): Outcome => {
                // What was kept until now (OSO-1577): the joins and the launch page's groups it just ran.
                completed = res.data?.completed ?? null;
                return "verified";
              },
              (err) => takeoverOf(err) ?? apiFailed("complete", err),
            ).finally(reread);
      setRecord({ ...rec!, outcome });
      return { outcome, created: true, web: rec!.web };
    },
    [api, meId, reread],
  );

  // `show` asks, and `move` shows what came of it.
  const showRef = useRef<(r: Outcome, web?: WebStart) => void>(() => {});
  const moving = useRef(false);
  const move = useCallback(
    async (token: string, web?: WebStart) => {
      if (moving.current) return;
      moving.current = true;
      const r = await api.takeOverMitid(token).then(
        (res): Outcome => {
          completed = res.data?.completed ?? null;
          return "verified";
        },
        // An offer that ran out (ten minutes) is "try again": MitID once more makes a new one.
        (err) => apiFailed("takeover", err),
      );
      reread();
      moving.current = false;
      showRef.current(r, web);
    },
    [api, reread],
  );

  const show = useCallback(
    (r: Outcome, web?: WebStart) => {
      if (r === "verified") {
        const done = completed;
        completed = null;
        closeVerificationSheet();
        // Memberships, and what every row allows, have changed.
        const chat = done?.conversationJoins?.[0]?.conversation;
        if (done && (done.joins.length > 0 || done.createdGroups.length > 0 || chat)) void qc.invalidateQueries();
        toast(completedLine(done, tv, tdm.aGroupConversation) ?? tp.mitidVerified);
        // The link was followed to get into the conversation: that is where verifying ends (OSO-1713, D18).
        if (chat) openPath(`/beskeder/${chat.id}`);
        try {
          web?.reload(); // the page's own banner or button goes
        } catch {
          // Its WebView is gone.
        }
      } else if (r === "unavailable") {
        // The backend is older than this app: the web's flow, for this tap (`web=1` is not taken over).
        const path = web?.path ?? `/verificer?return=${encodeURIComponent(`/profil/${meId}`)}`;
        openWeb(`${path}${path.includes("?") ? "&" : "?"}web=1`);
      } else if (r === "cancelled") {
        // Their own choice: nothing is said.
      } else if ("takeover" in r) {
        const text = [tm.takeoverBody(r.takeover.maskedEmail), tm.takeoverConsequence, tm.takeoverOtherAccount, tm.takeoverOtherEmail];
        Alert.alert(tm.takeoverTitle, text.join("\n\n"), [
          { text: tc.cancel, style: "cancel" },
          { text: tm.takeoverConfirm, onPress: () => void move(r.takeover.token, web) },
        ]);
      } else Alert.alert(tm.failed, tm[r.failed]);
    },
    [toast, openWeb, openPath, meId, tm, tp, tv, tdm, tc, qc, move],
  );
  useEffect(() => {
    showRef.current = show;
  }, [show]);

  const start = useCallback(
    async (web?: WebStart) => {
      // null: Android's `dismiss` with no link yet — the record waits for a late one, which `take` shows.
      const flow = async (): Promise<Outcome | null> => {
        let authorizeUrl: string, state: string;
        try {
          ({ authorizeUrl, state } = (await api.startMitidAppFlow()).data);
        } catch (err) {
          return err instanceof ApiError && err.status === 404 ? "unavailable" : apiFailed("start", err);
        }
        setRecord({ state, userId: meId!, startedAt: Date.now(), web });
        // Fixture mode (Maestro on a simulator) cannot finish a real MitID login:
        // it skips the browser and pretends Idura answered with a code.
        if (FIXTURES) return handleReturn(`${MITID_RETURN}?code=fixture&state=${encodeURIComponent(state)}`, true)!.outcome;
        let r: WebBrowser.WebBrowserAuthSessionResult;
        try {
          // While the session is open, the MitID app's resume link is a wake-up only (routes.ts `isMitidResume`).
          mitidLink.live = true;
          r = await WebBrowser.openAuthSessionAsync(authorizeUrl, MITID_RETURN).finally(() => {
            mitidLink.live = false;
          });
        } catch (err) {
          // Android: the link may have reached `take` before the session threw.
          if (record?.state === state && record.outcome) return record.outcome;
          return failed("browser_threw", undefined, err);
        }
        if (r.type === "success") return handleReturn(r.url, true)!.outcome;
        // Android: the link may have reached `take` before the session said `dismiss`.
        if (record?.state === state && record.outcome) return record.outcome;
        if (r.type === "dismiss" && Platform.OS === "android") return null;
        return r.type === "cancel" || r.type === "dismiss" ? "cancelled" : failed(`browser_${r.type}`);
      };
      // A ref, not `busy`: a second tap before the re-render is refused too.
      if (running.current || meId === undefined) return;
      running.current = true;
      setBusy(true);
      setRecord(null); // first: a late link of an earlier flow no longer matches
      try {
        const r = await flow();
        // A flow that ended without taking a link forgets it — an abandoned one must not complete later.
        if (r !== null && !record?.outcome) setRecord(null);
        if (r !== null) show(r, web);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [api, meId, handleReturn, show],
  );

  // Every return link, and the one that cold-started the app (kept until now).
  useEffect(() => {
    if (meId === undefined) return;
    mitidLink.take = (url) => {
      const h = handleReturn(url, false);
      // Checked again when it resolves: a flow started meanwhile owns the screen, and discarded this record.
      if (h?.created && !running.current) void h.outcome.then((r) => !running.current && getRecord()?.outcome === h.outcome && show(r, h.web));
    };
    const pending = mitidLink.pending;
    mitidLink.pending = null;
    if (pending) mitidLink.take(pending);
    return () => {
      mitidLink.take = null;
    };
  }, [meId, handleReturn, show]);

  return useMemo(() => ({ busy, start }), [busy, start]);
}

/** `409 cprAlreadyBound` with an offer to move the verification here (OSO-1606), or null. */
function takeoverOf(err: unknown): Outcome | null {
  if (!(err instanceof ApiError) || errorCode(err.body) !== "cprAlreadyBound") return null;
  const t = (err.body as { error?: { takeover?: Partial<Takeover> } }).error?.takeover;
  return typeof t?.maskedEmail === "string" && typeof t.token === "string" ? { takeover: { maskedEmail: t.maskedEmail, token: t.token } } : null;
}

/**
 * THE CODE EXCHANGE, ONCE MORE IF IT NEVER GOT AN ANSWER. On iOS the session
 * can hand back its code while Theta is still behind the MitID app, and the
 * call then dies on the phone (status 0) without reaching us — seen
 * 2026-11-25 on a phone that was online throughout. The code was never used,
 * so it is tried again once the app is in front, within Idura's few minutes.
 */
async function exchangeOnceMore<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 0)) throw err;
    await inFront(30_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return call();
  }
}

/** Resolves when the app is active, or after `maxMs` whatever its state. */
function inFront(maxMs: number): Promise<void> {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      sub.remove();
      resolve();
    };
    const timer = setTimeout(done, maxMs);
    const sub = AppState.addEventListener("change", (s) => s === "active" && done());
  });
}

/** A refused call by its problem code; status 0 is the network. */
function apiFailed(step: string, err: unknown): Outcome {
  if (!(err instanceof ApiError)) return failed(`${step}_threw`, undefined, err);
  // The exchange's own: reported with the error text, which nothing else records.
  if (err.status === 0 && step === "complete") return failed("complete_offline", String(err.body), err);
  if (err.status === 0) return failed("offline");
  return failed(errorCode(err.body) ?? `${step}_http${err.status}`, undefined, err);
}

function failed(reason: string, detail?: string, err?: unknown): Outcome {
  const f = mitidFailure(reason);
  if (!f) return "cancelled";
  if (f.report) {
    Sentry.withScope((scope) => {
      scope.setTag("mitid.reason", reason);
      scope.setFingerprint(["mitid", reason, Platform.OS]);
      scope.setLevel("warning");
      scope.setExtras({ detail, platform: Platform.OS, error: err instanceof Error ? err.stack ?? err.message : err });
      Sentry.captureMessage(`[mitid] ${reason}`);
    });
  }
  return { failed: f.message };
}

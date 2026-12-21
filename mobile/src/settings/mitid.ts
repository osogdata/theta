import * as Sentry from "@sentry/react-native";
import { useQueryClient } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Platform } from "react-native";

import { useAuthMaybe, type Me } from "../auth/AuthProvider";
import { errorCode } from "../auth/http";
import { MITID_FLOW, MITID_TAKEN, readStored, writeStored } from "../cache";
import { FEED_PROMPTS_KEY } from "../cachePolicy";
import { FIXTURES, MITID_TAB_E2E, MITID_TAB_LEGACY, THETA_URL } from "../config";
import type { Api } from "../dm/api";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useT } from "../i18n";
import m from "../i18n/messages/mitid";
import profileMessages from "../i18n/messages/profile";
import verificationMessages from "../i18n/messages/verification";
import verifiedNameMessages from "../i18n/messages/verifiedName";
import dmMessages from "../i18n/messages/dm";
import { closeVerificationSheet } from "../verification/gate";
import { profileKey } from "../profile/hooks";
import { MITID_RESUME_PATH, MITID_RETURN, mitidLink } from "../shell/routes";
import { useToast } from "../ui/Toast";
import { serverMessage } from "../comments/hooks";
import common from "../i18n/messages/common";
import { mitidEarlier, mitidFailure, mitidLinkDetail, mitidOlderLink, mitidRefusal, mitidReturn, mitidSpent, mitidStillOpen, type MitidFlowRecord, type MitidMessage } from "./logic";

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
 * The new record still answers the member's earlier attempts that are live
 * (`earlier`, logic.ts): on Android the first one's link can arrive during the
 * second, and the server takes it as readily. Until the tab ran in Theta's own
 * task (`TAB_IN_THETAS_TASK`), a tap while an older attempt's tab was still open
 * only brought that tab back, so its link could come even from outside
 * `earlier`: a code not used yet still goes to the server, and a spent one opens
 * MitID once more (logic.ts `mitidOlderLink`). Kept for a tab an app from before
 * the change left behind.
 * Every return link — the session's result, Android's Linking, the link that
 * launched the app — goes through `handleReturn`: the first link for the
 * record's state makes the outcome and keeps it on the record; any later one
 * gets the same promise; a link for no live record is ignored. ONE place shows
 * an outcome: the running `start` (its own record's), else `take`.
 *
 * A CODE GOES TO THE SERVER ONCE (THETA-MOBILE-1K, THETA-APP-24, 2026-12-21).
 * Idura refuses a code the second time, and the server then says 422 though
 * the first exchange verified the member. The app sent one twice through
 * `exchangeOnceMore`'s retry, after a first call that died on the phone but
 * had reached the server (also minutes later: iOS holds the timer while Theta
 * is in the background, so the retry goes with the foreground's burst). So a
 * 422 of the exchange is checked against `/me/verification` before the member
 * is told it failed (`verifiedDespite`). And the spent states are on disk too
 * (`taken`, logic.ts `mitidSpent`): a link handed to a new process by Linking
 * found no record (it is written null on taking) and was dropped already, but
 * an older tab answering the session in a new process (`mitidOlderLink`) would
 * have had its spent code exchanged once more.
 *
 * The shell owns the flow (`useMitidFlow`) and hands `start` to the buttons; a
 * page's own MitID button is taken over (routes.ts `takeOverPattern`,
 * TabWebView). Closing the session, or Afbryd inside MitID, is the member's
 * own choice: no message, no report, a breadcrumb only (THETA-MOBILE-16: the
 * drop-offs were invisible). The one drop-off counted as an event is Android's
 * `promptStillOpen`, which ends an attempt that may have been approved.
 *
 * A MITID THAT VERIFIES ANOTHER ACCOUNT is refused (`409 cprAlreadyBound`):
 * a MitID never moves between accounts (drizzle/0201); the member is told to
 * sign in to that account, or to write to support to have it moved.
 *
 * TWO PURPOSES, ONE FLOW. "Navn bekræftet" reads the legal name from the same
 * MitID: `start(web, "name")` starts it as verifying does, and the purpose
 * rides on the flow record (on disk too, so a cold start's link completes it
 * the same way). Its code goes to `/me/verified-name/app-flow/complete`, which
 * stores nothing and answers the name's words and a ten-minute token; that
 * offer is handed to Indstillinger › Verificering (`useNameOffer`), where the
 * member picks the words to show. A flow without a purpose on its record is
 * verifying, as every record written before this was.
 *
 * "VERIFICÉR MED NAVN" (VerifyChoice.tsx). Verifying can bring the name in
 * the same run: `start(web, "verify", true)` keeps `withName` on the record,
 * and the code goes to `/me/identity-verification/app-flow/complete` with it.
 * The answer's `nameOffer` is handed to the
 * same picker, as the name purpose's is; with no name in it the member is
 * told so, and can try again from Indstillinger.
 */
export type MitidPurpose = "verify" | "name";
/** The words of MitID's name and the sealed token for `PUT /me/verified-name`; `at`: when it came (it lasts ten minutes). */
/** `afterVerify`: it came with verifying ("Verificér med navn"), so the picker's way out is "Spring over". */
/** `sameLegalName`: the confirmed name is on and MitID's legal name is the one it stands on (drizzle/0201). */
export type NameOffer = { token: string; words: string[]; at: number; afterVerify?: boolean; sameLegalName?: boolean };
/** `again`: the link came from an older attempt's tab and cannot answer; `start` opens MitID once more (logic.ts `mitidOlderLink`). */
/** `text`: the server's own words for a refusal it explains (under 18, no birthdate), shown instead of `failed`'s. */
/**
 * `{ verifiedWithName }`: verified, having asked for the name; null when MitID's answer had none to offer.
 * `nameProtected`: none, because the person has name and address protection (trying again cannot help).
 */
type Outcome =
  | "verified"
  | "cancelled"
  | "unavailable"
  | "again"
  | { failed: MitidMessage; text?: string }
  | { name: NameOffer }
  | { verifiedWithName: NameOffer | null; nameProtected?: boolean };
/** A flow started by a page's MitID button: its path (the fallback), and its WebView's reload. */
type WebStart = { path: string; reload: () => void };
/** `outcomeState`: the state whose link made `outcome` — the record's own, or an earlier attempt's. */
/** `purpose`: "name" for the confirmed name's flow; absent is verifying. `withName`: verifying that asks for the name too. */
type Flow = MitidFlowRecord & { purpose?: "name"; withName?: true; web?: WebStart; outcome?: Promise<Outcome>; outcomeState?: string };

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
/**
 * The states whose code went to the server, newest last: their links again are
 * spent (logic.ts `mitidSpent`). On disk, and not emptied with the record: the
 * record goes when its link is taken, the spent state must outlive it for the
 * older tab's link that a new process's session may bring (`mitidOlderLink`).
 */
let taken: string[] | undefined; // undefined: not read from disk yet
const getTaken = () => {
  if (taken) return taken;
  const stored = readStored<unknown>(MITID_TAKEN);
  return (taken = Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string") : []);
};
const spend = (state: string) => {
  const t = getTaken();
  if (t.push(state) > 10) t.shift();
  writeStored(MITID_TAKEN, t);
};
const getRecord = () => (record === undefined ? (record = readStored<Flow>(MITID_FLOW)) : record);
/** On disk only while no link was taken: a taken flow's later links are memory's to answer. */
const setRecord = (r: Flow | null) => {
  record = r;
  writeStored(MITID_FLOW, r && !r.outcome ? { state: r.state, userId: r.userId, startedAt: r.startedAt, earlier: r.earlier, purpose: r.purpose, withName: r.withName } : null);
};

/**
 * The name purpose's offer, until Indstillinger › Verificering takes it: the
 * screen that asked may be gone by the time the link comes (a cold start),
 * so it waits here and the screen is opened for it.
 */
let nameOffer: NameOffer | null = null;
const nameSubs = new Set<() => void>();
const setNameOffer = (o: NameOffer | null) => {
  nameOffer = o;
  for (const f of nameSubs) f();
};
const subscribeNameOffer = (f: () => void) => {
  nameSubs.add(f);
  return () => void nameSubs.delete(f);
};
/** The offer MitID's name purpose brought, and a way to drop it once saved or cancelled. */
export function useNameOffer(): { offer: NameOffer | null; clear: () => void } {
  const offer = useSyncExternalStore(subscribeNameOffer, () => nameOffer);
  return useMemo(() => ({ offer, clear: () => setNameOffer(null) }), [offer]);
}

export function useMitidFlow(
  me: Me | null,
  openWeb: (path: string) => void,
  openPath: (path: string) => void,
): { busy: boolean; start: (web?: WebStart, purpose?: MitidPurpose, withName?: boolean) => Promise<void> } {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const tp = useT(profileMessages);
  const tv = useT(verificationMessages);
  const tdm = useT(dmMessages);
  const tc = useT(common);
  const tn = useT(verifiedNameMessages);
  const refreshMe = useAuthMaybe()?.refreshMe;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const meId = me?.id;

  // Signed out, the shell unmounts: the next read of the record is the disk's, which forgetEverything emptied.
  useEffect(
    () => () => {
      record = undefined;
      taken = undefined;
      setNameOffer(null);
    },
    [],
  );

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
      // Diagnostics only: a record it cannot read must not stop the link.
      let seen: ReturnType<typeof mitidLinkDetail> | undefined;
      try {
        seen = mitidLinkDetail(rec, url, meId, Date.now());
      } catch {
        // `seen` stays undefined.
      }
      Sentry.addBreadcrumb({ category: "mitid", message: fromSession ? "session link" : "link", data: seen });
      // Idura's error without a state belongs to the live flow — running, or Android's kept one after `dismiss`.
      const state = back.state ?? ("reason" in back ? rec?.state : undefined);
      if (rec?.outcome && (rec.outcomeState ?? rec.state) === state) return { outcome: rec.outcome, created: false, web: rec.web };
      // A code goes to the server once: its link again, from any path or process, is spent (logic.ts `mitidSpent`).
      if (mitidSpent(back, getTaken())) {
        Sentry.addBreadcrumb({ category: "mitid", message: "spent link", data: seen });
        return fromSession ? { outcome: Promise.resolve("again"), created: true } : null;
      }
      const refused = mitidRefusal(rec, state, meId, Date.now());
      // An older attempt's tab answered this session (THETA-MOBILE-12): see what it brought before refusing it.
      const older = refused === "stateMismatch" && fromSession ? mitidOlderLink(rec!, back, Date.now()) : null;
      if (older === "again") return { outcome: Promise.resolve("again"), created: true };
      if (refused && !older) {
        if (fromSession) return { outcome: Promise.resolve(failed(refused, undefined, undefined, seen)), created: true };
        Sentry.addBreadcrumb({ category: "mitid", message: "link dropped", data: { refused } });
        return null;
      }
      if (!("reason" in back)) spend(back.state);
      const outcome =
        "reason" in back
          ? Promise.resolve(failed(back.reason, back.detail))
          : rec!.purpose === "name"
            ? // Nothing is stored by this call: no profile to read again.
              exchangeOnceMore(() => api.completeVerifiedNameAppFlow(back.code, back.state)).then(
                (res): Outcome => ({
                  name: { token: res.data.token, words: res.data.words, at: Date.now(), sameLegalName: res.data.sameLegalName === true },
                }),
                (err) => nameRefusal(err) ?? apiFailed("complete", err),
              )
            : exchangeOnceMore(() => api.completeMitidAppFlow(back.code, back.state, rec!.withName)).then(
              (res): Outcome => {
                // What was kept until now (OSO-1577): the joins and the launch page's groups it just ran.
                completed = res.data?.completed ?? null;
                return rec!.withName
                  ? { verifiedWithName: offerOf(res.data?.nameOffer), nameProtected: res.data?.nameProtected === true }
                  : "verified";
              },
              async (err): Promise<Outcome> => {
                if (!(await verifiedDespite(api, err))) return apiFailed("complete", err);
                // The first exchange's answer is gone with it: what it ran, and the name it may have offered.
                completed = null;
                return rec!.withName ? { verifiedWithName: null } : "verified";
              },
            ).finally(reread);
      setRecord({ ...rec!, outcome, outcomeState: state });
      return { outcome, created: true, web: rec!.web };
    },
    [api, meId, reread],
  );

  const show = useCallback(
    (r: Outcome, web?: WebStart) => {
      if (r === "verified" || (typeof r === "object" && "verifiedWithName" in r)) {
        const offer = r === "verified" ? undefined : r.verifiedWithName;
        const nameProtected = r !== "verified" && r.nameProtected === true;
        const done = completed;
        completed = null;
        closeVerificationSheet();
        // Memberships, and what every row allows, have changed: on every verified outcome, since a forgiven second
        // exchange (backend #311) and `verifiedDespite` answer without what the first one ran. Once, so cheap.
        const chat = done?.conversationJoins?.[0]?.conversation;
        void qc.invalidateQueries();
        const line = completedLine(done, tv, tdm.aGroupConversation);
        // No name came with "Verificér med navn": said in the same toast ("Du er verificeret, men ..."), as success is.
        toast(
          offer === null
            ? [line, nameProtected ? tn.nameProtected : tn.nameNotFetched].filter(Boolean).join(" ")
            : line ?? tp.mitidVerified,
        );
        if (offer) {
          // "Verificér med navn": on to the picker, before anything else (the conversation is a tap away).
          const shown = nameSubs.size > 0;
          setNameOffer(offer);
          if (!shown) openPath(MITID_RESUME_PATH);
        }
        // The link was followed to get into the conversation: that is where verifying ends (OSO-1713, D18).
        if (chat && !offer) openPath(`/beskeder/${chat.id}`);
        try {
          web?.reload(); // the page's own banner or button goes
        } catch {
          // Its WebView is gone.
        }
      } else if (r === "unavailable") {
        // The backend is older than this app: the web's flow, for this tap (`web=1` is not taken over).
        const path = web?.path ?? `/verificer?return=${encodeURIComponent(`/profil/${meId}`)}`;
        openWeb(`${path}${path.includes("?") ? "&" : "?"}web=1`);
      } else if (r === "cancelled" || r === "again") {
        // Their own choice: nothing is said.
      } else if ("name" in r) {
        // To the picker on Indstillinger › Verificering; opened for it when it is not on screen.
        const shown = nameSubs.size > 0;
        setNameOffer(r.name);
        if (!shown) openPath(MITID_RESUME_PATH);
      } else Alert.alert(tm.failed, r.text ?? tm[r.failed]);
    },
    [toast, openWeb, openPath, meId, tm, tp, tv, tdm, tn, qc],
  );
  // `start` again from the prompt below, which `start` itself shows.
  const startRef = useRef<(web?: WebStart, purpose?: MitidPurpose, withName?: boolean) => Promise<void>>(async () => {});

  /**
   * ANDROID: THETA IS IN FRONT AGAIN, AND NO LINK CAME (`dismiss` with no link).
   * The member closed the tab, or came back by Theta's icon, often after
   * approving in the MitID app: the tab runs in Theta's task
   * (`TAB_IN_THETAS_TASK`), and Theta's singleTask MainActivity coming back
   * clears it, so the attempt is over and they saw nothing. A link on its way
   * arrives within a moment (the tab's own redirect also brings Theta in
   * front), so after a pause they are told, if this flow is still open and
   * unanswered: start over, and next time wait to be sent back. Starting over
   * keeps this attempt answerable (`earlier`), so a late link from it still counts.
   */
  const promptStillOpen = useCallback(
    (state: string, web?: WebStart, purpose?: MitidPurpose, withName?: boolean) => {
      setTimeout(() => {
        const rec = getRecord();
        if (AppState.currentState !== "active" || running.current || !mitidStillOpen(rec, state, Date.now())) return;
        // The one drop-off that is counted (an event, not only a breadcrumb): a cancel is too common for one.
        Sentry.withScope((scope) => {
          scope.setTag("mitid.reason", "still_open");
          scope.setFingerprint(["mitid", "still_open", Platform.OS]);
          scope.setLevel("info");
          scope.setExtras({ flowAgeS: Math.round((Date.now() - rec!.startedAt) / 1000), earlier: rec!.earlier?.length ?? 0 });
          Sentry.captureMessage("[mitid] still_open");
        });
        const pressed = (button: string) => Sentry.addBreadcrumb({ category: "mitid", message: `still open: ${button}` });
        Alert.alert(tm.stillOpenTitle, tm.stillOpenBody, [
          { text: tc.close, style: "cancel", onPress: () => pressed("close") },
          {
            text: tm.startOver,
            onPress: () => {
              pressed("start over");
              void startRef.current(web, purpose, withName);
            },
          },
        ]);
      }, STILL_OPEN_AFTER_MS);
    },
    [tm, tc],
  );

  const start = useCallback(
    async (web?: WebStart, purpose: MitidPurpose = "verify", withName = false) => {
      // The flow this tap began, for the prompt above.
      let begun: string | undefined;
      // null: Android's `dismiss` with no link yet — the record waits for a late one, which `take` shows.
      const flow = async (): Promise<Outcome | null> => {
        let authorizeUrl: string, state: string;
        try {
          ({ authorizeUrl, state } = (await api.startMitidAppFlow()).data);
        } catch (err) {
          // A server without the app flow: the web's /verificer for verifying; the name has no such way back.
          return err instanceof ApiError && err.status === 404 && purpose === "verify" ? "unavailable" : apiFailed("start", err);
        }
        setRecord({ state, userId: meId!, startedAt: Date.now(), web, earlier, ...(purpose === "name" && { purpose }), ...(purpose === "verify" && withName && { withName: true as const }) });
        Sentry.addBreadcrumb({ category: "mitid", message: "start", data: { earlier: earlier.length, prevAnswered } });
        begun = state;
        // Fixture mode (Maestro on a simulator) cannot finish a real MitID login:
        // it skips the browser and pretends Idura answered with a code.
        if (FIXTURES && !MITID_TAB_E2E) return handleReturn(`${MITID_RETURN}?code=fixture&state=${encodeURIComponent(state)}`, true)!.outcome;
        if (MITID_TAB_E2E) authorizeUrl = tabTestUrl(state);
        let r: WebBrowser.WebBrowserAuthSessionResult;
        try {
          // While the session is open, the MitID app's resume link is a wake-up only (routes.ts `isMitidResume`).
          mitidLink.live = true;
          r = await WebBrowser.openAuthSessionAsync(authorizeUrl, MITID_RETURN, MITID_TAB_LEGACY ? {} : TAB_IN_THETAS_TASK).finally(() => {
            mitidLink.live = false;
          });
        } catch (err) {
          // Android: the link may have reached `take` before the session threw.
          const answered = record?.state === state && !!record.outcome;
          Sentry.addBreadcrumb({ category: "mitid", message: "browser threw", data: { answered } });
          if (answered) return record!.outcome!;
          return failed("browser_threw", undefined, err);
        }
        if (r.type === "success") return handleReturn(r.url, true)!.outcome;
        // Android: the link may have reached `take` before the session said `dismiss`.
        if (record?.state === state && record.outcome) return record.outcome;
        // The outcomes nobody hears of otherwise (THETA-MOBILE-16): the way the session ended, for the trail.
        Sentry.addBreadcrumb({ category: "mitid", message: `session ${r.type}` });
        if (r.type === "dismiss" && Platform.OS === "android") return null;
        return r.type === "cancel" || r.type === "dismiss" ? "cancelled" : failed(`browser_${r.type}`);
      };
      // A ref, not `busy`: a second tap before the re-render is refused too.
      if (running.current || meId === undefined) return;
      running.current = true;
      setBusy(true);
      // The attempts this one replaces, still answered (logic.ts `mitidEarlier`), not one that made its outcome,
      // and only one of the same purpose: the record's purpose decides where its links' codes go.
      const prev = getRecord();
      const earlier = (prev?.purpose ?? "verify") === purpose ? mitidEarlier(prev, meId, Date.now()) : [];
      // An answered attempt is not kept in `earlier`: its link arriving again would be refused (THETA-MOBILE-12).
      const prevAnswered = !!getRecord()?.outcome;
      setRecord(null); // first: a taken or expired flow no longer answers
      try {
        let r = await flow();
        // The older attempt's link closed its tab (expo-web-browser's `onNewIntent`): once more, in a new tab.
        if (r === "again") {
          Sentry.addBreadcrumb({ category: "mitid", message: "again" });
          r = await flow();
          if (r === "again") r = failed("stateMismatch");
        }
        // A flow that ended without taking a link forgets it — an abandoned one must not complete later.
        if (r !== null && !record?.outcome) setRecord(null);
        if (r !== null) show(r, web);
        else if (begun) promptStillOpen(begun, web, purpose, withName);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [api, meId, handleReturn, show, promptStillOpen],
  );
  useEffect(() => {
    startRef.current = start;
  }, [start]);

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

/** How long a link on its way may take after Theta is in front again, before the member is told the tab is still open. */
const STILL_OPEN_AFTER_MS = 3000;

/**
 * ANDROID: THE MITID TAB RUNS IN THETA'S OWN TASK (THETA-MOBILE-12, OSO-1718).
 * By default expo-web-browser opens the Custom Tab through a proxy activity
 * in a task of its own (`.webContainer`), started with FLAG_ACTIVITY_NEW_TASK
 * and the URL in an extra. While an older attempt's task is still there, a new
 * start only brings that task back: Android compares the intents without their
 * extras, so the new authorize URL is dropped and the member gets the OLD tab,
 * whose page sends the old link again. Nothing removes that task once Theta's
 * process has been restarted (the proxy is found through a static reference),
 * so on a phone that kills Theta in the background every tap, and every retry,
 * gets the same tab (a Samsung Galaxy A14, 2026-12-08). In Theta's own task
 * there is no second task to come back: the link to MainActivity (singleTask)
 * clears the tab above it. iOS ignores the option.
 *
 * The cost: Theta's icon (or any link into Theta) clears the tab too, so a
 * member who approves in the MitID app and then opens Theta themselves has to
 * start over (`promptStillOpen` says so). The MitID app closing by itself goes
 * back to Theta's task with the tab on top, which finishes the attempt.
 */
const TAB_IN_THETAS_TASK: WebBrowser.AuthSessionOpenOptions = { createTask: false };

/**
 * The tab test (.maestro-mitid/): the first attempt opens a page the member
 * leaves unfinished, every later one the website's real hand-off page, which
 * sends the fixture code back. Counted on disk, because the test also kills
 * Theta between attempts and fixture mode keeps nothing else (cache.ts).
 */
function tabTestUrl(state: string): string {
  let attempt = 0;
  try {
    const f = new File(Paths.cache, "theta-mitid-tab-test");
    if (f.exists) attempt = Number(f.textSync()) || 0;
    else f.create();
    f.write(String(attempt + 1));
  } catch {
    // Counted as a first attempt.
  }
  return attempt ? `${THETA_URL}/verificer?code=fixture&state=${encodeURIComponent(state)}` : `${THETA_URL}/om`;
}

/** Verifying's `nameOffer` as the picker takes it; null for none (or a server from before it). */
function offerOf(o: { token: string; words: string[]; sameLegalName?: boolean } | null | undefined): NameOffer | null {
  return o && typeof o.token === "string" && Array.isArray(o.words)
    ? { token: o.token, words: o.words, at: Date.now(), afterVerify: true, sameLegalName: o.sameLegalName === true }
    : null;
}

/**
 * THE CODE EXCHANGE, ONCE MORE IF IT NEVER GOT AN ANSWER. On iOS the session
 * can hand back its code while Theta is still behind the MitID app, and the
 * call then dies on the phone (status 0) without reaching us — seen
 * 2026-11-25 on a phone that was online throughout. The code was never used,
 * so it is tried again once the app is in front, within Idura's few minutes.
 * Sometimes it WAS used: the call reached the server, which verified the
 * member, and only its answer was lost; the retry then gets a 422, which
 * `verifiedDespite` reads against `/me/verification`. That retry may come
 * minutes later: iOS holds the timer and `inFront` while Theta is in the
 * background, so it goes with the foreground's burst of requests (the second
 * exchange 3-4 minutes after the first, THETA-APP-24). The retry stays: when
 * the first call really died, it is the only way the code gets through.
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

/**
 * A 422 FROM THE EXCHANGE MAY BE THE SECOND EXCHANGE OF A CODE THAT ALREADY
 * VERIFIED THE MEMBER (THETA-MOBILE-1K, THETA-APP-24): the first call reached
 * the server but its answer never reached the phone (`exchangeOnceMore`), or
 * the same link was handed to the app once more. Idura refuses the used code,
 * the server says 422, and `/me` says verified. So before the member is told
 * it failed, verification is read again: verified by MitID is the outcome,
 * whatever the exchange said. A server from #311 on answers 201 itself; this
 * is for the ones before it. Only a 422: any other refusal is what it says.
 * The verify purpose's only; the name purpose stores nothing to read back.
 * Read twice, a second apart: the retry can overtake the first call, still
 * binding on the server (#311 waits the same way). Counted as an event (an
 * info, not a warning: nothing is wrong for the member), once per exchange:
 * the old 422 warning goes with it, and a breadcrumb after a success reaches
 * nobody. Nothing about the member in it.
 */
async function verifiedDespite(api: Api, err: unknown): Promise<boolean> {
  if (!(err instanceof ApiError && err.status === 422)) return false;
  const verified = async () => {
    const v = await api.myVerification().then((res) => res.data, () => null);
    return !!v?.isVerified && !!v.mitIdVerifiedAt;
  };
  if (!(await verified())) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (!(await verified())) return false;
  }
  Sentry.withScope((scope) => {
    scope.setTag("mitid.reason", "verified_despite_422");
    scope.setFingerprint(["mitid", "verified_despite_422", Platform.OS]);
    scope.setLevel("info");
    Sentry.captureMessage("[mitid] verified_despite_422");
  });
  return true;
}

/**
 * The name purpose's refusals, in the server's words and not reported: a 422
 * (no name in MitID's answer, a MitID that is not this account's), or a 403/409
 * it explains. Null for anything else, which goes the way verifying's does.
 */
function nameRefusal(err: unknown): Outcome | null {
  if (!(err instanceof ApiError) || ![403, 409, 422].includes(err.status)) return null;
  const said = serverMessage(err, "");
  return said ? { failed: "unexpected", text: said } : null;
}

/** A refused call by its problem code; status 0 is the network. */
function apiFailed(step: string, err: unknown): Outcome {
  if (!(err instanceof ApiError)) return failed(`${step}_threw`, undefined, err);
  // The exchange's own: reported with the error text, which nothing else records.
  if (err.status === 0 && step === "complete") return failed("complete_offline", String(err.body), err);
  if (err.status === 0) return failed("offline");
  const code = errorCode(err.body);
  // Refusals the server words itself: 403 under 18 (the member's own circumstances, not reported),
  // 422 no birthdate in MitID's answer (reported). 409 cprAlreadyBound is the app's own copy (mitidFailure).
  const said = serverMessage(err, "");
  if (said && (code === "forbidden" || code === "conflict")) return { failed: "unexpected", text: said };
  const f = failed(code ?? `${step}_http${err.status}`, undefined, err);
  return said && code === "validationFailed" && typeof f === "object" && "failed" in f ? { ...f, text: said } : f;
}

/** `link`: what the refused return link was (logic.ts `mitidLinkDetail`). */
function failed(reason: string, detail?: string, err?: unknown, link?: ReturnType<typeof mitidLinkDetail>): Outcome {
  const f = mitidFailure(reason);
  // What is not reported still leaves a breadcrumb (THETA-MOBILE-16): the member's own cancel, or their own circumstances.
  if (!f || !f.report) Sentry.addBreadcrumb({ category: "mitid", message: f ? "refused, theirs" : "cancelled", data: { reason } });
  if (!f) return "cancelled";
  if (f.report) {
    Sentry.withScope((scope) => {
      scope.setTag("mitid.reason", reason);
      scope.setFingerprint(["mitid", reason, Platform.OS]);
      scope.setLevel("warning");
      scope.setExtras({ detail, platform: Platform.OS, error: err instanceof Error ? err.stack ?? err.message : err, ...(link && { link }) });
      Sentry.captureMessage(`[mitid] ${reason}`);
    });
  }
  return { failed: f.message };
}

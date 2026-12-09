/**
 * Render every email template to disk so a human can look at it.
 *
 *   node --experimental-strip-types tools/render-emails.ts --out /some/dir
 *
 * Nothing here touches a database, a queue or a transport — the templates are
 * pure functions of their arguments, which is the property that makes this
 * script three imports long. It reads `FRONTEND_URL`, `THETA_EMAIL_FROM` and
 * `THETA_EMAIL_REPLY_TO` the same way the running service does, so the preview
 * shows the links and the sender identity THIS environment would actually send.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.ts";
import {
  buildActivationEmail,
  buildExistingUserInviteEmail,
  buildOperatorDigestEmail,
  buildThetaVerifiedEmail,
  buildVerificationAnnouncementEmail,
  buildFeedbackReplyEmail,
  buildGroupLinkActivationEmail,
  buildGroupLinkExistingUserEmail,
  buildInviteEmail,
  buildPasswordResetEmail,
  buildAccountDeletedEmail,
  buildDataExportReadyEmail,
  escapeHtml,
  selectTransport,
  type ComposedEmail,
} from "../src/modules/mail/index.ts";
import {
  buildDigestEmail,
  buildNotificationEmail,
} from "../src/modules/notifications/email.ts";
import {
  activationUrl,
  existingUserInviteUrl,
  groupInviteLinkUrl,
  groupLinkSignupUrl,
  passwordResetUrl,
  signupInviteUrl,
} from "../src/modules/auth/links.ts";

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? args[outIndex + 1]! : "/tmp/theta-email-preview";

// A DATABASE_URL is not needed to render a template, but `config()` demands
// one. A throwaway value keeps this script runnable anywhere.
process.env.DATABASE_URL ??= "postgres://unused/unused";

const cfg = config();

const notification = (title: string, body: string, url: string) => ({
  title,
  body,
  icon: "/icon-192.png",
  badge: "/icon-192.png",
  tag: "theta",
  data: { url, notification_id: 1 },
});

/**
 * A REAL-LENGTH TOKEN, because the copy-this-link line is the widest element
 * in most of these mails and its width is a design decision. Every token the
 * service mints is 32 random bytes as hex, or an HMAC-SHA256 digest as hex —
 * 64 characters either way (`src/modules/auth/tokens.ts`). A short stand-in
 * shows the fallback link at half its true length and hides the wrap.
 */
const TOKEN = "3f8a1c7d0b45e926af13d8c50e7b2649fd0a83b71c65e409d2f7a8b6c31e5074";

const previews: { name: string; mail: ComposedEmail }[] = [
  {
    name: "01-invitation-ny-bruger",
    mail: buildInviteEmail({
      to: "ny.bruger@example.dk",
      groupName: "Grønne Gårdlaug",
      url: signupInviteUrl(TOKEN),
    }),
  },
  {
    name: "02-invitation-eksisterende-bruger",
    mail: buildExistingUserInviteEmail({
      to: "kendt.bruger@example.dk",
      groupName: "Grønne Gårdlaug",
      url: existingUserInviteUrl(TOKEN),
    }),
  },
  {
    name: "03-aktivering",
    mail: buildActivationEmail({
      to: "ny.bruger@example.dk",
      url: activationUrl(TOKEN),
    }),
  },
  {
    name: "04-nulstil-adgangskode",
    mail: buildPasswordResetEmail({
      to: "ada@example.dk",
      url: passwordResetUrl(TOKEN),
    }),
  },
  {
    name: "04b-konto-slettet",
    mail: buildAccountDeletedEmail({ to: "ada@example.dk" }),
  },
  {
    name: "04c-data-klar",
    mail: buildDataExportReadyEmail({
      to: "ada@example.dk",
      url: "https://app.theta.dk/indstillinger/privatliv",
      expiresAt: new Date("2026-10-01T12:00:00Z"),
    }),
  },
  /**
   * THE TWO GROUP-LINK MAILS AND THE FEEDBACK REPLY WERE MISSING, and the
   * first of them is the one the OSO-455 screenshot is OF. A preview tool that
   * covers seven of nine templates is how a design pass ships having never
   * looked at two of them.
   *
   * Every link here comes from `src/modules/auth/links.ts`, the same call the
   * route makes. Hand-building one is how a preview comes to show a path the
   * service never sends — `/grupper/<slug>` for the existing-account mail,
   * which really points at `/invitationer/link/<token>` and is a third longer.
   */
  {
    name: "05-gruppelink-vaelg-adgangskode",
    mail: buildGroupLinkActivationEmail({
      to: "ny.bruger@example.dk",
      groupName: "Sandkassen",
      url: groupLinkSignupUrl(TOKEN),
    }),
  },
  {
    name: "06-gruppelink-eksisterende-konto",
    mail: buildGroupLinkExistingUserEmail({
      to: "kendt.bruger@example.dk",
      groupName: "Sandkassen",
      url: groupInviteLinkUrl(TOKEN),
    }),
  },
  {
    name: "07-svar-paa-feedback",
    mail: buildFeedbackReplyEmail({
      to: "ada@example.dk",
      replyTo: "ops@example.org",
      recipientName: "Ada",
      adminName: "Jakob Ørum Lindholm",
      adminAvatar: `${cfg.frontendUrl}/api/v1/media/letter-avatars/N/3/96.png`,
      subject: "Svar på din feedback",
      body: "Tak for din besked — knappen var faktisk i stykker på små skærme.\n\nDet er rettet nu, og det ruller ud i løbet af dagen.",
      // Multi-line on purpose: feedback arrives as a typed message or a voice
      // transcript, and its line breaks have to survive into the quote.
      original:
        "Knappen i toppen virker ikke på min telefon.\nJeg har prøvet både Safari og Chrome.\n\nDet er en iPhone 12.",
    }),
  },
  {
    name: "07b-morgenmail-drift",
    mail: buildOperatorDigestEmail({
      to: "ops@example.org",
      feedback: [
        {
          submitterName: "Ada Lovelace",
          submitterEmail: "ada@example.dk",
          // Multi-line on purpose: the breaks a member typed have to survive
          // into the quote, the same way they do in the reply above.
          message:
            "Knappen i toppen virker ikke på min telefon.\nJeg har prøvet både Safari og Chrome.\n\nDet er en iPhone 12.",
          hasVoice: true,
          imageCount: 2,
        },
        { submitterName: null, submitterEmail: null, message: null, hasVoice: true, imageCount: 0 },
      ],
      verificationRequests: [
        { requesterName: "Bo Hansen", requesterEmail: "bo@example.dk", reason: "Jeg bor i udlandet og har ikke MitID." },
      ],
    }),
  },
  {
    name: "07d-verificering-varsel",
    mail: buildVerificationAnnouncementEmail({ to: "ada@example.dk", date: "15. januar 2027" }),
  },
  {
    name: "07e-verificeret-af-theta",
    mail: buildThetaVerifiedEmail({
      to: "ada@example.dk",
      joined: ["Fælleshaven"],
      requested: ["Cykelværkstedet"],
      created: [],
    }),
  },
  {
    name: "08-notifikation-enkelt",
    mail: buildNotificationEmail(
      [notification("Ada kommenterede dit opslag", "Det lyder som en god idé!", "/opslag/1")],
      "medlem@example.dk",
      4711,
    )!,
  },
  {
    name: "09-notifikation-bundtet",
    mail: buildNotificationEmail(
      [
        notification("Ada kommenterede dit opslag", "Det lyder som en god idé!", "/opslag/1"),
        notification("Bo reagerede på dit opslag", "", "/opslag/1"),
        notification("Cille inviterede dig til Havedag", "Lørdag kl. 10", "/begivenheder/7"),
      ],
      "medlem@example.dk",
      4711,
    )!,
  },
  /**
   * OSO-1050: a group chat of nine messages between two people, folded to its
   * first and newest two, beside a 1:1 and a notification that is not a message.
   */
  {
    name: "09b-notifikation-gruppechat",
    mail: buildNotificationEmail(
      [
        ...[
          ["Niels", "Hjælper du med at finde et lokale til mødet på torsdag?"],
          ["Niels", "Vi er nok 20"],
          ["Hjælperen", "Selvfølgelig. Skal det være i nærheden af stationen?"],
          ["Niels", "Ja gerne"],
          ["Hjælperen", "Biblioteket har et mødelokale til 24 personer."],
          ["Niels", "Hvad koster det?"],
          ["Hjælperen", "Det er gratis for foreninger."],
          ["Niels", "Perfekt, så booker vi det"],
          ["Hjælperen", "Jeg har sendt en forespørgsel til biblioteket."],
        ].map(([sender, text]) => ({
          ...notification(`${sender} skrev i en gruppesamtale`, text!, "/beskeder/12"),
          mergeKey: "dm:12",
          chat: { conversation: "Bestyrelsen", sender: sender!, senderId: sender === "Niels" ? 1 : 2, event: null },
        })),
        ...["Hej! Kommer du i morgen?", "Jeg tager kage med"].map((text) => ({
          ...notification("Ada Nielsen sendte dig en besked", text, "/beskeder/13"),
          mergeKey: "dm:13",
          chat: { conversation: "Ada Nielsen", sender: "Ada", senderId: 3, event: null },
        })),
        notification("Bo reagerede på dit opslag", "", "/opslag/1"),
      ],
      "medlem@example.dk",
      4711,
    )!,
  },
  /**
   * THE REPORTER'S SCENARIO, exactly (OSO-451): two new posts and one comment
   * on a post that is NOT new, all in one group. Before the fix this rendered
   * as "Nye opslag" + "Nye kommentarer" and the comment said only "Vibeke
   * kommenterede i Læsekredsen", with nothing to say what it was a comment on.
   */
  {
    name: "10-digest",
    mail: buildDigestEmail(
      [
        {
          heading: "Grønne Gårdlaug",
          clusters: [
            {
              lead: {
                title: "Ada skrev",
                meta: "i dag kl. 14.32",
                body: "Er der nogen der har en trailer jeg må låne på lørdag?",
                url: "/opslag/1",
              },
              comments: [
                {
                  title: "Bo kommenterede",
                  meta: "i dag kl. 15.05",
                  body: "Ja, du må gerne låne min. Den står i skuret.",
                  url: "/opslag/1#kommentar-11",
                },
              ],
            },
            {
              lead: {
                title: "Anonym skrev",
                meta: "i dag kl. 09.10",
                body: "Jeg synes vi skal tale om støjen fra gården.",
                url: "/opslag/2",
              },
            },
            {
              context: {
                name: "Frederik Emil Clausen",
                snippet: "Vi har søgt puljen til fælles solceller, og jeg tænkte…",
                url: "/opslag/3",
              },
              comments: [
                {
                  title: "Vibeke kommenterede",
                  meta: "i går kl. 21.40",
                  body: "Vi ses torsdag!",
                  url: "/opslag/3#kommentar-12",
                },
                {
                  title: "Ada kommenterede",
                  meta: "i dag kl. 07.55",
                  body: "Fantastisk — hvornår starter vi?",
                  url: "/opslag/3#kommentar-13",
                },
              ],
              more: { count: 4, url: "/opslag/3" },
            },
          ],
        },
        {
          heading: "Sandkassen",
          clusters: [
            {
              context: { name: "Bo Jensen", snippet: "Bo Jensens opslag", url: "/opslag/4" },
              comments: [
                {
                  title: "Cille kommenterede",
                  meta: "12. sep. kl. 17.00",
                  body: "Jeg tager kage med.",
                  url: "/opslag/4#kommentar-14",
                },
              ],
              // One over the cap, so the preview shows the singular too.
              more: { count: 1, url: "/opslag/4" },
            },
          ],
        },
        {
          heading: "Nye begivenheder",
          clusters: [
            {
              lead: {
                title: "Loppemarked i gården",
                meta: "20. sep. kl. 11.00",
                body: "Gårdhaven",
                url: "/begivenheder/9",
              },
            },
          ],
        },
        {
          heading: "Kommende begivenheder",
          clusters: [
            {
              lead: {
                title: "Havedag",
                meta: "i morgen kl. 10.00",
                body: "Gårdhaven",
                url: "/begivenheder/7",
              },
            },
          ],
        },
      ],
      "medlem@example.dk",
      4711,
    )!,
  },
];

mkdirSync(outDir, { recursive: true });

/**
 * Each preview is wrapped in a header showing the envelope — From, Reply-To,
 * To, Subject — because half of what is being reviewed here IS the envelope,
 * and a browser will not show it otherwise. The wrapper is not part of the
 * email; the `.txt` file next to it is the exact plain-text part, and the
 * `.html` body below the rule is the exact HTML part.
 */
function page(mail: ComposedEmail): string {
  const rows: [string, string][] = [
    ["From", cfg.THETA_EMAIL_FROM],
    ["Reply-To", mail.replyTo ?? cfg.THETA_EMAIL_REPLY_TO],
    ["To", mail.to],
    ["Subject", mail.subject],
    ["kind", mail.kind],
  ];
  return [
    '<!doctype html><meta charset="utf-8">',
    `<title>${escapeHtml(mail.subject)}</title>`,
    '<div style="font:13px/1.6 ui-monospace,monospace;padding:16px;background:#111;color:#eee;">',
    rows
      .map(([k, v]) => `<div><span style="color:#888;">${k}:</span> ${escapeHtml(v)}</div>`)
      .join(""),
    "</div>",
    mail.html,
  ].join("\n");
}

for (const { name, mail } of previews) {
  writeFileSync(join(outDir, `${name}.html`), page(mail), "utf8");
  writeFileSync(
    join(outDir, `${name}.txt`),
    [
      `From: ${cfg.THETA_EMAIL_FROM}`,
      `Reply-To: ${mail.replyTo ?? cfg.THETA_EMAIL_REPLY_TO}`,
      `To: ${mail.to}`,
      `Subject: ${mail.subject}`,
      "",
      mail.text,
      "",
    ].join("\n"),
    "utf8",
  );
}

const index = [
  '<!doctype html><meta charset="utf-8"><title>Theta email previews</title>',
  '<div style="font:15px/1.7 -apple-system,system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;">',
  "<h1>Theta email previews</h1>",
  "<p>Rendered by <code>backend/tools/render-emails.ts</code>. Every template the service can send.</p>",
  "<table><tr><th align=left>Template</th><th align=left>HTML</th><th align=left>Text</th></tr>",
  ...previews.map(
    ({ name, mail }) =>
      `<tr><td>${escapeHtml(mail.subject)}</td>` +
      `<td><a href="${name}.html">${name}.html</a></td>` +
      `<td><a href="${name}.txt">.txt</a></td></tr>`,
  ),
  "</table>",
  "<h2>Environment these were rendered with</h2><pre>" +
    escapeHtml(
      [
        `FRONTEND_URL          ${cfg.frontendUrl}`,
        `THETA_EMAIL_FROM      ${cfg.THETA_EMAIL_FROM}`,
        `THETA_EMAIL_REPLY_TO  ${cfg.THETA_EMAIL_REPLY_TO}`,
        `THETA_EMAILS_ENABLED  ${cfg.THETA_EMAILS_ENABLED}`,
        `transport             ${selectTransport().reason}`,
      ].join("\n"),
    ) +
    "</pre>",
  "</div>",
].join("\n");
writeFileSync(join(outDir, "index.html"), index, "utf8");

// eslint-disable-next-line no-console
console.log(
  `${previews.length} templates -> ${outDir}\n` +
    `  FRONTEND_URL=${cfg.frontendUrl}\n` +
    `  from=${cfg.THETA_EMAIL_FROM} reply-to=${cfg.THETA_EMAIL_REPLY_TO}\n` +
    `  transport=${selectTransport().reason} enabled=${cfg.THETA_EMAILS_ENABLED}`,
);

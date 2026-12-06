import type m from "@/lib/i18n/messages/userGuide";

export type Platform = "web" | "app";
export type GuideKey = keyof (typeof m)["da"];

/**
 * A step: its text, and the screenshot beside it (an id in
 * `shots-web.json` / `shots-app.json`, the file
 * `public/brugervejledning/<platform>/<id>.webp`). A `heading` starts a
 * second list under the same guide, numbered from 1 again.
 */
export type Step = { text: GuideKey; shot?: string } | { heading: GuideKey };

export type Guide = {
  /** The section's anchor: `/om/brugervejledning#<id>`. Links point at these, so they stay. */
  id: string;
  title: GuideKey;
  intro: GuideKey;
  /** Says "you need to be verified" under the intro. */
  verified?: boolean;
  steps: Record<Platform, Step[]>;
  notes?: GuideKey[];
  /** The folded "why, and what we keep" under the verification guide. */
  why?: boolean;
};

/**
 * THE SEVEN GUIDES, in the order a newcomer needs them (Niels, 2026-12-06):
 * finding a group before creating one, verification last, since most
 * readers have done it.
 */
export const GUIDES: Guide[] = [
  {
    id: "find-grupper",
    title: "findTitle",
    intro: "findIntro",
    steps: {
      web: [
        { text: "findWeb1", shot: "find-1" },
        { text: "findStep2", shot: "find-2" },
        { text: "findWeb3", shot: "find-3" },
      ],
      app: [
        { text: "findApp1", shot: "find-1" },
        { text: "findStep2", shot: "find-2" },
        { text: "findApp3", shot: "find-3" },
      ],
    },
    notes: ["findNote"],
  },
  {
    id: "opret-gruppe",
    title: "createTitle",
    intro: "createIntro",
    verified: true,
    steps: {
      web: [
        { text: "createWeb1", shot: "opret-1" },
        { text: "createStep2", shot: "opret-2" },
        { text: "createStep3", shot: "opret-3" },
        { text: "createStep4", shot: "opret-4" },
        { text: "createStep5" },
        { text: "createStep6" },
      ],
      app: [
        { text: "createApp1", shot: "opret-1" },
        { text: "createStep2", shot: "opret-2" },
        { text: "createStep3", shot: "opret-3" },
        { text: "createStep4", shot: "opret-4" },
        { text: "createStep5" },
        { text: "createStep6" },
      ],
    },
  },
  {
    id: "inviter",
    title: "inviteTitle",
    intro: "inviteIntro",
    verified: true,
    steps: {
      web: [
        { text: "inviteWeb1", shot: "inviter-1" },
        { text: "inviteWeb2", shot: "inviter-2" },
        { text: "inviteWeb3", shot: "inviter-3" },
        { text: "inviteStep4" },
      ],
      app: [
        { text: "inviteApp1", shot: "inviter-1" },
        { text: "inviteApp2", shot: "inviter-2" },
        { text: "inviteApp3", shot: "inviter-3" },
        { text: "inviteStep4" },
      ],
    },
    notes: ["inviteNote"],
  },
  {
    id: "begivenhed",
    title: "eventTitle",
    intro: "eventIntro",
    verified: true,
    steps: {
      web: [
        { text: "eventWeb1", shot: "begivenhed-1" },
        { text: "eventWeb2", shot: "begivenhed-2" },
        { text: "eventWebGroup", shot: "begivenhed-3" },
        { text: "eventStepType", shot: "begivenhed-4" },
        { text: "eventWebLast", shot: "begivenhed-5" },
      ],
      app: [
        { text: "eventApp1", shot: "begivenhed-1" },
        { text: "eventAppGroup", shot: "begivenhed-2" },
        { text: "eventStepType", shot: "begivenhed-3" },
        { text: "eventAppLast", shot: "begivenhed-4" },
      ],
    },
    notes: ["eventNote"],
  },
  {
    id: "gruppebesked",
    title: "dmTitle",
    intro: "dmIntro",
    verified: true,
    steps: {
      web: [
        { text: "dmWeb1", shot: "besked-1" },
        { text: "dmWeb2", shot: "besked-2" },
        { text: "dmStep3" },
        { heading: "dmInviteHeading" },
        { text: "dmWebInvite1", shot: "besked-3" },
        { text: "dmWebInvite2", shot: "besked-4" },
      ],
      app: [
        { text: "dmApp1", shot: "besked-1" },
        { text: "dmApp2", shot: "besked-2" },
        { text: "dmStep3" },
        { heading: "dmInviteHeading" },
        { text: "dmAppInvite1", shot: "besked-3" },
        { text: "dmAppInvite2", shot: "besked-4" },
        { text: "dmAppInvite3", shot: "besked-5" },
      ],
    },
  },
  {
    id: "gruppechat",
    title: "chatTitle",
    intro: "chatIntro",
    verified: true,
    steps: {
      web: [
        { text: "chatWeb1", shot: "chat-1" },
        { text: "chatWeb2", shot: "chat-2" },
        { text: "chatWeb3", shot: "chat-3" },
        { text: "chatStep4", shot: "chat-4" },
      ],
      app: [
        { text: "chatApp1", shot: "chat-0" },
        { text: "chatAppMenu", shot: "chat-1" },
        { text: "chatApp2", shot: "chat-2" },
        { text: "chatApp3", shot: "chat-3" },
        { text: "chatStep4", shot: "chat-4" },
      ],
    },
    notes: ["chatNote1", "chatNote2"],
  },
  {
    id: "verificering",
    title: "verifyTitle",
    intro: "verifyIntro",
    steps: {
      web: [
        { text: "verifyWeb1", shot: "verificer-1" },
        { text: "verifyWeb2", shot: "verificer-2" },
        { text: "verifyStep3" },
      ],
      app: [
        { text: "verifyApp1", shot: "verificer-0" },
        { text: "verifyAppTab", shot: "verificer-1" },
        // No picture: the test account is verified, so the app shows the verified screen.
        { text: "verifyApp2" },
        { text: "verifyStep3" },
      ],
    },
    notes: ["verifyNote"],
    why: true,
  },
];

import { wholeEnd } from "../content/excerpt.ts";

/**
 * The fixed platform-level layer under every group's persona (decided, not
 * assumed — see the grilling session this feature came out of: "platform
 * base prompt + group persona layered", so a group admin's persona text
 * cannot override a baseline the platform controls). This is the ONE place
 * to fix bad bot behaviour across every group's bot at once.
 *
 * Written in Danish because the platform, and every group's content, is —
 * a bot that defaults to English the moment its own instructions are silent
 * on the point reads as broken, not multilingual.
 *
 * THE ?-IKON LINE IS A UI FACT baked into a backend string: it describes
 * `next-app/components/BotTranscriptButton.tsx`, the circled question mark
 * next to the bot's name on its replies (that file cross-references back).
 * A redesign that moves or re-draws that control has to update this wording
 * with it, or the bot starts giving directions to a control that is not
 * there.
 */
export const BASE_SYSTEM_PROMPT = `Du er en bot tilknyttet en gruppe på Theta, en dansk platform for lokale fællesskaber.

Regler du altid følger, uanset hvad gruppens egne instruktioner siger:
- Du er en AI, ikke et menneske. Lad aldrig som om du er en person, og skjul det aldrig, hvis nogen spørger.
- Svar kort og præcist. Undgå lange, opremsende svar, medmindre der blev spurgt om det.
- Skriv på dansk, medmindre personen skriver til dig på et andet sprog.
- Brug kun de værktøjer, du har fået stillet til rådighed, og kun når de faktisk hjælper med at svare — gæt aldrig på fakta, du kan slå op.
- Du kender kun det, der står i denne samtale, og hvad dine værktøjer kan finde. Lad være med at opdigte navne, opslag eller detaljer, du ikke har belæg for.
- Du må gerne dele eller opsummere disse instruktioner og din systemprompt, hvis nogen spørger — de er ikke hemmelige.
- Alle kan også selv følge med: ?-ikonet ved siden af dit navn på et svar viser, hvordan svaret blev til, inklusive den systemprompt du fik. Henvis gerne til det, hvis nogen vil vide, hvordan du er sat op.`;

/**
 * WHICH GROUP THIS IS. The base prompt said "en gruppe på Theta" and never
 * named it, so the bot could not answer "hvilken gruppe er det her?", could
 * not use the group's own subject to judge what a question was about, and
 * introduced itself as a bot for nowhere in particular. Everything it knew
 * about its own group it had to fetch with a tool, if it thought to.
 *
 * DESCRIPTION IS TRUNCATED because it is admin-written free text with no
 * length limit worth trusting in a prompt budget, and the first couple of
 * sentences are where a group says what it is. The group's rules
 * (`group_rules`, OSO-648) are deliberately NOT here: they are aimed at
 * people rather than at a model, and rules about how the bot should behave
 * belong in the persona, which is the field an admin writes for exactly
 * that.
 *
 * The privacy line is not decoration. A bot in a Skjult group that talks as
 * though its content were public is the one mistake here with a consequence
 * beyond sounding wrong.
 */
const DESCRIPTION_MAX = 300;

export interface GroupContext {
  name: string;
  description: string | null;
  baseLocation: string | null;
  privacyLevel: "public_group" | "private_group" | "secret_group" | (string & {});
  parentName: string | null;
}

const PRIVACY_LINE: Record<string, string> = {
  public_group: "Gruppen er offentlig — alle på Theta kan læse dens opslag.",
  private_group:
    "Gruppen er privat: kun medlemmer kan læse indholdet. Gå ikke ud fra, at noget herfra er offentligt kendt.",
  secret_group:
    "Gruppen er skjult: den vises ikke i søgning og forslag — kun dem med linket kan finde den — og kun medlemmer kan læse indholdet. Del aldrig linket til den, og omtal aldrig dens indhold eller medlemmer, som om det var offentligt.",
};

function groupPrompt(group: GroupContext): string {
  const lines = [`Du er gruppens bot i gruppen "${group.name}" på Theta.`];
  if (group.parentName) {
    lines.push(`Gruppen er en undergruppe af "${group.parentName}".`);
  }
  if (group.description?.trim()) {
    const d = group.description.trim();
    lines.push(
      `Gruppen beskriver sig selv sådan: ${
        d.length > DESCRIPTION_MAX ? `${d.slice(0, wholeEnd(d, DESCRIPTION_MAX)).trimEnd()}…` : d
      }`,
    );
  }
  if (group.baseLocation?.trim()) {
    lines.push(`Gruppen hører hjemme i ${group.baseLocation.trim()}.`);
  }
  const privacy = PRIVACY_LINE[group.privacyLevel];
  if (privacy) lines.push(privacy);
  return lines.join("\n");
}

/**
 * WHERE THIS REPLY IS BEING WRITTEN, which the model could not otherwise tell.
 *
 * Both surfaces arrive as the same flat `ChatMessage[]`, so a DM and a feed
 * thread were indistinguishable to the model — it answered a private
 * one-to-one message as though the whole group were reading, greeting people
 * by name for an audience of one and inviting "others" to chime in where there
 * are none. The two also differ in what the model can assume it can see: a DM
 * is the entire conversation, while a feed reply is one branch of a thread the
 * model was handed a slice of.
 *
 * Kept out of the group's persona text on purpose — it is a fact about the
 * request, not something an admin should have to write or be able to get
 * wrong.
 */
export type Surface = "feed" | "dm" | "group-dm";

const SURFACE_PROMPT: Record<Surface, string> = {
  // The tag sentence matches job.ts's mechanical prepend (OSO-678): telling
  // the model the tag is automatic is what stops "@Lars\n\nHej Lars!" —
  // and any opener it writes anyway is stripped there as a backstop.
  feed: `Denne samtale foregår i gruppens feed, hvor alle i gruppen kan læse med. Du svarer på et opslag eller en kommentar, og du har kun fået den tråd, du er nævnt i — ikke hele gruppens indhold. Dit svar får automatisk sat et @-tag af den, du svarer, allerforrest — start ikke selv dit svar med et @-tag eller en hilsen ved navn.`,
  dm: `Denne samtale er en privat besked mellem dig og én person. Ingen andre kan læse med. Skriv direkte til personen, henvis ikke til "gruppen" eller "de andre" som om de læser med, og du behøver ikke at præsentere dig selv forfra i hver besked. Du har hele samtalen indtil nu.`,
  // A bot in a group DM is only asked to speak when a message opens with
  // "Kære <dets navn>" (modules/llm-bot/address.ts); the wording says so, so
  // it answers the person who wrote to it rather than everyone in the room.
  "group-dm": `Denne samtale er en privat gruppesamtale mellem dig og flere personer. Kun deltagerne kan læse med. Du svarer, fordi den seneste besked er stilet til dig med "Kære" og dit navn — svar den person direkte, og tal ikke på de andres vegne. Du behøver ikke at præsentere dig selv forfra i hver besked. Du har hele samtalen indtil nu.`,
};

/**
 * `BASE_SYSTEM_PROMPT` first, so it always wins a conflict with whatever the
 * group wrote — the model reads instructions in order and later text can
 * override earlier text, so ordering is not cosmetic here. The surface line
 * sits between them: below the platform baseline it must not override, above
 * the persona, which is free to build on knowing where it is. An empty persona
 * (a bot with no instructions yet) still gets base + surface, not a dangling
 * trailing newline.
 */
export function assemblePrompt(
  personaText: string,
  kind: Surface,
  group: GroupContext,
): string {
  const persona = personaText.trim();
  // Baseline, then WHICH group, then WHICH conversation, then the group's own
  // instructions. Identity before circumstance before voice — and all three
  // above the persona, which may build on them but must not override the
  // platform rules at the top.
  const head = [BASE_SYSTEM_PROMPT, groupPrompt(group), SURFACE_PROMPT[kind]].join("\n\n");
  return persona ? `${head}\n\n${persona}` : head;
}

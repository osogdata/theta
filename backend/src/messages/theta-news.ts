import { defineMessages } from "../lib/i18n.ts";

/** "Nyheder fra Theta" (OSO-2326): the refusals its routes give. */
const da = {
  /** DELETE /posts/{id} on a Nyt post: it has its own address. */
  managedOnNews: "Opslag i Nyheder fra Theta slettes på siden Nyheder fra Theta.",
  commentsClosed: "Der er lukket for kommentarer på dette opslag.",
  headlineMissing: "Skriv en overskrift.",
  headlineTooLong: (max: number) => `Overskriften må højst være ${max} tegn.`,
  alreadyPublished: "Opslaget er udgivet, så tidspunktet kan ikke ændres.",
};

export default defineMessages({
  da,
  en: {
    managedOnNews: "Posts in News from Theta are deleted on the News from Theta page.",
    commentsClosed: "Comments are closed on this post.",
    headlineMissing: "Write a headline.",
    headlineTooLong: (max: number) => `The headline can be at most ${max} characters.`,
    alreadyPublished: "The post is published, so its time can't be changed.",
  },
  kl: da,
  klPending: ["managedOnNews", "commentsClosed", "headlineMissing", "headlineTooLong", "alreadyPublished"],
});

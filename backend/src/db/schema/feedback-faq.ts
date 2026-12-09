import { foreignKey, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { fk, pk, timestamps } from "./_shared.ts";

/**
 * SPØRGSMÅL OG SVAR: the feedback members write most often, answered, in
 * topics. One list for the whole site, written by its admins
 * (`PUT /feedback-faq`). Ids never reach the API: the editor saves the whole
 * list at once, so a row is known by its place.
 */
export const feedbackFaqTopics = pgTable("feedback_faq_topics", {
  id: pk(),
  position: integer().notNull(),
  name: text().notNull(),
  ...timestamps,
});

export const feedbackFaqQuestions = pgTable(
  "feedback_faq_questions",
  {
    id: pk(),
    topicId: fk().notNull(),
    position: integer().notNull(),
    question: text().notNull(),
    answer: text().notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "feedback_faq_questions_topic_id_fkey",
      columns: [t.topicId],
      foreignColumns: [feedbackFaqTopics.id],
    }).onDelete("cascade"),
    index("feedback_faq_questions_topic_id_idx").on(t.topicId),
  ],
);

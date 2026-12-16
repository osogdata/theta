import { z } from "zod";

/** Ofte stillede spørgsmål on the wire: topics in order, each with its questions in order. */
export const MAX_FEEDBACK_FAQ_TOPICS = 30;
export const MAX_FEEDBACK_FAQ_QUESTIONS = 50;

const questionFields = {
  question: z.string().trim().min(1).max(300),
  /** Paragraphs split by a blank line, as the FAQ on /om. */
  answer: z.string().trim().min(1).max(8000),
};
const topicFields = { name: z.string().trim().min(1).max(120) };

export const FeedbackFaqQuestionSchema = z
  .object(questionFields)
  .meta({ id: "FeedbackFaqQuestion" });

export const FeedbackFaqTopicSchema = z
  .object({ ...topicFields, questions: z.array(FeedbackFaqQuestionSchema) })
  .meta({ id: "FeedbackFaqTopic" });

export const FeedbackFaqSchema = z
  .object({
    topics: z.array(FeedbackFaqTopicSchema),
    can: z.object({ edit: z.boolean() }),
  })
  .meta({ id: "FeedbackFaq" });

export const SetFeedbackFaqBodySchema = z
  .strictObject({
    topics: z
      .array(
        z.strictObject({
          ...topicFields,
          questions: z
            .array(z.strictObject(questionFields))
            .max(MAX_FEEDBACK_FAQ_QUESTIONS),
        }),
      )
      .max(MAX_FEEDBACK_FAQ_TOPICS),
  })
  .meta({ id: "SetFeedbackFaq" });

export type FeedbackFaqTopic = z.infer<typeof FeedbackFaqTopicSchema>;

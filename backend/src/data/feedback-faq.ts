import { asc } from "drizzle-orm";
import { feedbackFaqQuestions, feedbackFaqTopics } from "../db/schema/index.ts";
import type { FeedbackFaqTopic } from "../schemas/feedback-faq.ts";
import type { DataContext } from "./context.ts";

/**
 * SPØRGSMÅL OG SVAR — one list, the same for every reader, so no viewer
 * predicate (as `news_items`). Writes are the site's admins: the route checks
 * it, and the tables' write policy checks it again.
 */
export async function list(ctx: DataContext): Promise<FeedbackFaqTopic[]> {
  const topics = await ctx.tx
    .select({ id: feedbackFaqTopics.id, name: feedbackFaqTopics.name })
    .from(feedbackFaqTopics)
    .orderBy(asc(feedbackFaqTopics.position), asc(feedbackFaqTopics.id));
  const questions = await ctx.tx
    .select({
      topicId: feedbackFaqQuestions.topicId,
      question: feedbackFaqQuestions.question,
      answer: feedbackFaqQuestions.answer,
    })
    .from(feedbackFaqQuestions)
    .orderBy(asc(feedbackFaqQuestions.position), asc(feedbackFaqQuestions.id));
  return topics.map((topic) => ({
    name: topic.name,
    questions: questions
      .filter((q) => q.topicId === topic.id)
      .map(({ question, answer }) => ({ question, answer })),
  }));
}

/** The whole list, replaced: the editor saves what it shows, in that order. */
export async function replace(ctx: DataContext, topics: FeedbackFaqTopic[]): Promise<void> {
  // Cascades to the questions.
  await ctx.tx.delete(feedbackFaqTopics);
  for (const [position, topic] of topics.entries()) {
    const [row] = await ctx.tx
      .insert(feedbackFaqTopics)
      .values({ position, name: topic.name })
      .returning({ id: feedbackFaqTopics.id });
    if (topic.questions.length === 0) continue;
    await ctx.tx.insert(feedbackFaqQuestions).values(
      topic.questions.map((q, i) => ({
        topicId: row!.id,
        position: i,
        question: q.question,
        answer: q.answer,
      })),
    );
  }
}

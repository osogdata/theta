import type { FastifyInstance } from "fastify";
import { feedbackFaqRepo } from "../../data/index.ts";
import { defineRoute, PUBLIC, STAFF } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { canAdministerSite } from "../../modules/discovery/capabilities.ts";
import {
  FeedbackFaqSchema,
  SetFeedbackFaqBodySchema,
} from "../../schemas/feedback-faq.ts";

/**
 * SPØRGSMÅL OG SVAR — `/feedback-faq`: the feedback members write most often,
 * answered, in topics. Read by anybody, signed in or not (it is a page under
 * /om); written by the site's admins, the whole list at once.
 */
export async function feedbackFaqRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/feedback-faq",
    visibility: PUBLIC,
    summary: "Ofte stillede spørgsmål: emner med spørgsmål og svar.",
    description:
      "The same list for every reader, topics and questions in order. " +
      "`can.edit` is true for a site admin.",
    response: { data: FeedbackFaqSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      const topics = await request.data((ctx) => feedbackFaqRepo.list(ctx));
      return ok({ topics, can: { edit: !!user && canAdministerSite(user) } });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/feedback-faq",
    visibility: STAFF,
    summary: "Gem hele listen med svar på feedback.",
    description:
      "Site admins only. The body is the whole list, in order: topics and " +
      "questions left out are deleted. Answers with the list as `GET` does.",
    schema: { body: SetFeedbackFaqBodySchema },
    response: { data: FeedbackFaqSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const topics = await request.data(async (ctx) => {
        await feedbackFaqRepo.replace(ctx, request.body.topics);
        return feedbackFaqRepo.list(ctx);
      });
      return ok({ topics, can: { edit: true } });
    },
  });
}

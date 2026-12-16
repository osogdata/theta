/**
 * The mail domain. ONE transport, ONE kill switch, ONE sender identity, ONE
 * queue. Read `transport.ts` first — it explains why this module exists.
 *
 *   // in a route, INSIDE request.data(), with the write the mail is about
 *   await sendEmailInTx(ctx, buildPasswordResetEmail({ to, url }), request.log);
 *
 * `outbox.ts` says when `sendEmail()`, on the queue's own connection, is
 * still the right call.
 *
 * Nothing outside this module may call a transport directly; `deliverEmail()`
 * is the only door and `runMailJob()` is the only caller of it that a route
 * can reach.
 */
export {
  closeEmailTransport,
  deliverEmail,
  emailsEnabled,
  emailTransport,
  LoggingTransport,
  resetEmailTransport,
  selectTransport,
  setEmailTransport,
  ResendApiTransport,
  ResendBatchTransport,
  rateLimitWaitMs,
  SmtpTransport,
  smtpTransportOptions,
  type ComposedEmail,
  type EmailKind,
  type EmailTransport,
  type OutgoingEmail,
  type SmtpSettings,
} from "./transport.ts";
export {
  runMailJob,
  mailedInTx,
  sendEmail,
  sendEmailInTx,
  sendEmails,
  URGENT_MAIL_KINDS,
  URGENT_MAIL_PRIORITY,
  type MailLogger,
} from "./outbox.ts";
export {
  appUrl,
  BRAND,
  buildAccountDeletedEmail,
  buildDataExportReadyEmail,
  buildActivationEmail,
  buildOperatorDigestEmail,
  buildFeedbackReplyEmail,
  buildVerificationReplyEmail,
  buildStaffDmReportEmail,
  buildThetaVerifiedEmail,
  buildContentRemovedEmail,
  buildVerificationAnnouncementEmail,
  buildExistingUserInviteEmail,
  buildConversationLinkActivationEmail,
  buildConversationLinkExistingUserEmail,
  buildGroupLinkActivationEmail,
  buildGroupLinkExistingUserEmail,
  buildInviteEmail,
  buildOrganisationVouchEmail,
  buildPasswordResetEmail,
  buildLoginCodeEmail,
  buildSignupCodeEmail,
  buildEventSignupEmail,
  buildGroupCreationConfirmEmail,
  GROUP_CREATION_TTL_DAYS,
  buildAccountCodeEmail,
  buildEmailChangeCodeEmail,
  buildEmailChangedEmail,
  buildTwoStepEmail,
  type TwoStepChange,
  buildNameChangedEmail,
  chat,
  cta,
  escapeHtml,
  feedCard,
  feedLabel,
  feedLead,
  fitText,
  fineprint,
  heading,
  layout,
  paragraph,
  paragraphHtml,
  RESET_TTL_HOURS,
  LOGIN_CODE_TTL_MINUTES,
  NAME_BYTES,
  row,
  settingsFooterText,
  strong,
  type FeedCard,
  type LayoutOptions,
} from "./templates.ts";

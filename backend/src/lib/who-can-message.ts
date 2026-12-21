/**
 * "Hvem kan skrive til dig" (OSO-1341; three levels since Kontakter R13,
 * drizzle/0228), most open first: Alle; Kontakter og folk, jeg deler en
 * gruppe med; Kun kontakter. It decides only who may START a conversation
 * (`messagingVerdict`), never one that already exists.
 */
export const WHO_CAN_MESSAGE = ["everyone", "contacts_and_groups", "contacts"] as const;
export type WhoCanMessage = (typeof WHO_CAN_MESSAGE)[number];

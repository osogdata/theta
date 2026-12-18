import type { components, EntityId } from "@theta/api-client";
import { thetaApi, dataOf, unwrapV1 } from "./theta";

/**
 * ORGANISATIONSKONTI v1 on `/api/v1` (backend drizzle/0216). An organisation
 * is its own account; the person behind it (the owner) manages it from
 * Indstillinger → Organisationer, and a group admin asks it in as admin.
 */

type Schemas = components["schemas"];
export type OwnedOrganisation = Schemas["OwnedOrganisation"];
export type ErhvervLogin = Schemas["ErhvervLogin"];
export type OrganisationGroupInvite = Schemas["OrganisationGroupInvite"];
export type OrganisationFacts = Schemas["OrganisationFacts"];
export type ErhvervRequest = Schemas["OrganisationErhvervRequest"];
export type PublicErhvervRequest = Schemas["PublicOrganisationErhvervRequest"];
export type ErhvervRequestLogin = Schemas["OrganisationErhvervRequestLogin"];
type UserSummary = Schemas["UserSummary"];
type OrgId = EntityId<"organisation">;
type InviteId = EntityId<"organisationGroupInvite">;
type UserId = EntityId<"user">;
type RequestId = EntityId<"organisationErhvervRequest">;

export const MY_ORGANISATIONS_KEY = ["v1", "me", "organisations"] as const;
export const MY_ORGANISATION_INVITES_KEY = ["v1", "me", "organisation-invites"] as const;
export const groupOrganisationInvitesKey = (ref: string) => ["v1", "group", ref, "organisation-invites"] as const;
export const ADMIN_ORGANISATIONS_KEY = ["v1", "admin", "organisations"] as const;

/** The organisations this person owns or is offered, and whether they may make one. */
export async function fetchMyOrganisations(): Promise<{
  organisations: OwnedOrganisation[];
  canCreate: boolean;
  requests: ErhvervRequest[];
}> {
  return dataOf(await thetaApi.http.GET("/me/organisations", {}));
}

/** MitID Erhverv's id token, read: a sealed claim (30 minutes) and what it says. */
export async function erhvervLogin(idToken: string): Promise<ErhvervLogin> {
  return dataOf<ErhvervLogin>(await thetaApi.http.POST("/organisations/erhverv", { body: { idToken } }));
}

/** The account, from a claim: the activation mail goes to `email`. */
export async function createOrganisation(body: { claim: string; name: string; email: string }): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(await thetaApi.http.POST("/organisations", { body }));
}

/** A company signatory's claim for the same CVR makes them the owner. */
export async function takeOverOrganisation(id: OrgId, claim: string): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(
    await thetaApi.http.POST("/organisations/{id}/takeover", { params: { path: { id } }, body: { claim } }),
  );
}

export async function resendActivation(id: OrgId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/organisations/{id}/activation-mail", { params: { path: { id } } }));
}

/** Removes the organisation's two-step and signs it out everywhere. A step-up (the transport). */
export async function resetOrganisationTwoStep(id: OrgId): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(
    await thetaApi.http.POST("/organisations/{id}/two-step-reset", { params: { path: { id } } }),
  );
}

export async function offerOwnership(id: OrgId, userId: UserId): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(
    await thetaApi.http.PUT("/organisations/{id}/owner-offer", { params: { path: { id } }, body: { userId } }),
  );
}

export async function withdrawOwnerOffer(id: OrgId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/organisations/{id}/owner-offer", { params: { path: { id } } }));
}

export async function acceptOwnership(id: OrgId): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(
    await thetaApi.http.POST("/organisations/{id}/owner-offer/accept", { params: { path: { id } } }),
  );
}

/** Signed in AS an organisation: the groups asking it to be their admin. */
export async function fetchMyOrganisationInvites(): Promise<OrganisationGroupInvite[]> {
  return dataOf(await thetaApi.http.GET("/me/organisation-invites", {}));
}

export async function acceptOrganisationInvite(id: InviteId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/me/organisation-invites/{id}/accept", { params: { path: { id } } }));
}

export async function declineOrganisationInvite(id: InviteId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/me/organisation-invites/{id}", { params: { path: { id } } }));
}

/** Verified organisations by name, for a group admin to invite. */
export async function searchOrganisations(q: string): Promise<UserSummary[]> {
  return dataOf(await thetaApi.http.GET("/organisations", { params: { query: { q } } }));
}

export async function fetchGroupOrganisationInvites(ref: string): Promise<OrganisationGroupInvite[]> {
  return dataOf(await thetaApi.http.GET("/groups/{ref}/organisation-invites", { params: { path: { ref } } }));
}

export async function inviteOrganisation(ref: string, organisationUserId: UserId): Promise<OrganisationGroupInvite> {
  return dataOf<OrganisationGroupInvite>(
    await thetaApi.http.POST("/groups/{ref}/organisation-invites", {
      params: { path: { ref } },
      body: { organisationUserId },
    }),
  );
}

export async function withdrawOrganisationInvite(ref: string, id: InviteId): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.DELETE("/groups/{ref}/organisation-invites/{id}", { params: { path: { ref, id } } }),
  );
}

/* Somebody else's MitID Erhverv (backend drizzle/0220). */

/** A link for whoever holds the organisation's MitID Erhverv. `url` is in this answer only. */
export async function createErhvervRequest(): Promise<ErhvervRequest> {
  return dataOf<ErhvervRequest>(await thetaApi.http.POST("/organisations/erhverv-requests", {}));
}

/** A new link for an unanswered request; the old one stops working. */
export async function renewErhvervRequestLink(id: RequestId): Promise<ErhvervRequest> {
  return dataOf<ErhvervRequest>(
    await thetaApi.http.POST("/organisations/erhverv-requests/{id}/link", { params: { path: { id } } }),
  );
}

export async function cancelErhvervRequest(id: RequestId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.DELETE("/organisations/erhverv-requests/{id}", { params: { path: { id } } }));
}

export const publicErhvervRequestKey = (token: string) => ["v1", "organisation-erhverv-request", token] as const;

/** The request's page, signed out: who asks. */
export async function fetchPublicErhvervRequest(token: string): Promise<PublicErhvervRequest> {
  return dataOf(
    await thetaApi.http.GET("/organisation-erhverv-requests/token/{token}", { params: { path: { token } } }),
  );
}

/** The holder's MitID Erhverv login on the request's page, read and not yet stored. */
export async function erhvervRequestLogin(token: string, idToken: string): Promise<ErhvervRequestLogin> {
  return dataOf<ErhvervRequestLogin>(
    await thetaApi.http.POST("/organisation-erhverv-requests/token/{token}/erhverv", {
      params: { path: { token } },
      body: { idToken },
    }),
  );
}

/** "Giv adgang". */
export async function confirmErhvervRequest(token: string, confirmation: string): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.POST("/organisation-erhverv-requests/token/{token}/confirm", {
      params: { path: { token } },
      body: { confirmation },
    }),
  );
}

/** The `state` that brings MitID's callback on /verificer back to the request's page (middleware.ts). */
export const erhvervRequestState = (token: string) => `org.${token}`;

/* Staff (/admin). */

export async function fetchAdminOrganisations(): Promise<OwnedOrganisation[]> {
  return dataOf(await thetaApi.http.GET("/admin/organisations", {}));
}

export async function adminCreateOrganisation(body: Schemas["AdminCreateOrganisationBodyInput"]): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(await thetaApi.http.POST("/admin/organisations", { body }));
}

export async function adminUpdateOrganisation(
  id: OrgId,
  body: Schemas["AdminUpdateOrganisationBodyInput"],
): Promise<OwnedOrganisation> {
  return dataOf<OwnedOrganisation>(
    await thetaApi.http.PATCH("/admin/organisations/{id}", { params: { path: { id } }, body }),
  );
}

/* MitID Erhverv on /verificer. */

/** `/verificer?formaal=organisation`: MitID Erhverv, for Indstillinger → Organisationer. */
export const ERHVERV_PURPOSE = "organisation";
const ERHVERV_KEY = "theta-organisation-erhverv";
const CLAIM_KEY = "theta-organisation-claim";
export const ORGANISATIONS_PATH = "/indstillinger/organisationer";

export function markErhverv(underWay: boolean): void {
  try {
    if (underWay) window.sessionStorage.setItem(ERHVERV_KEY, "1");
    else window.sessionStorage.removeItem(ERHVERV_KEY);
  } catch {
    // No storage: the way back reads as a personal verification, which the backend refuses.
  }
}

export function erhvervUnderWay(): boolean {
  try {
    return window.sessionStorage.getItem(ERHVERV_KEY) === "1";
  } catch {
    return false;
  }
}

/** The answer of the Erhverv login, for the settings page to pick up once. */
export function keepErhvervLogin(login: ErhvervLogin): void {
  try {
    window.sessionStorage.setItem(CLAIM_KEY, JSON.stringify(login));
  } catch {
    // No storage: the settings page shows the start again.
  }
}

export function takeErhvervLogin(): ErhvervLogin | null {
  try {
    const raw = window.sessionStorage.getItem(CLAIM_KEY);
    window.sessionStorage.removeItem(CLAIM_KEY);
    return raw ? (JSON.parse(raw) as ErhvervLogin) : null;
  } catch {
    return null;
  }
}

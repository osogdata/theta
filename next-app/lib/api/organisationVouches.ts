import type { components, EntityId } from "@theta/api-client";
import { thetaApi, dataOf, unwrapV1 } from "./theta";

/**
 * ORGANISATIONS VOUCH FOR ADULTS (backend drizzle/0211, OSO-2344). A person
 * with "Kan verificere" for an organisation invites an adult into the groups
 * it runs; the invitee counts as verified there, and only there.
 */

type Schemas = components["schemas"];
export type OrganisationVouching = Schemas["OrganisationVouching"];
export type OrganisationVouch = Schemas["OrganisationVouch"];
export type OrganisationVoucher = Schemas["OrganisationVoucher"];
export type PublicVouch = Schemas["PublicVouch"];
export type VouchedBy = Schemas["VouchedBy"];
type OrgId = EntityId<"organisation">;
type UserId = EntityId<"user">;
type VouchId = EntityId<"organisationVouch">;
type GroupId = EntityId<"group">;

/** Where the role holder's page lives: Indstillinger → Organisationer → the organisation. */
export const vouchingPath = (id: number) => `/indstillinger/organisationer/${id}`;
export const vouchingKey = (id: number) => ["v1", "organisation", id, "vouching"] as const;
export const publicVouchKey = (token: string) => ["v1", "organisation-vouch", token] as const;

export async function fetchVouching(id: OrgId): Promise<OrganisationVouching> {
  return dataOf(await thetaApi.http.GET("/organisations/{id}/vouching", { params: { path: { id } } }));
}

/** Offer a colleague "Kan verificere"; it is live once they accept. */
export async function offerVoucher(id: OrgId, userId: UserId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/organisations/{id}/vouchers", { params: { path: { id } }, body: { userId } }));
}

export async function acceptVoucher(id: OrgId): Promise<void> {
  unwrapV1<null>(await thetaApi.http.POST("/organisations/{id}/vouchers/accept", { params: { path: { id } } }));
}

/** Take the role or the offer away, or (your own id) step down or say no. */
export async function removeVoucher(id: OrgId, userId: UserId): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.DELETE("/organisations/{id}/vouchers/{userId}", { params: { path: { id, userId } } }),
  );
}

export async function createVouch(
  id: OrgId,
  body: { name: string; email: string; groupIds: GroupId[]; adult: boolean },
): Promise<OrganisationVouch> {
  return dataOf(await thetaApi.http.POST("/organisations/{id}/vouches", { params: { path: { id } }, body }));
}

export async function resendVouch(id: OrgId, vouchId: VouchId): Promise<OrganisationVouch> {
  return dataOf(
    await thetaApi.http.POST("/organisations/{id}/vouches/{vouchId}/resend", { params: { path: { id, vouchId } } }),
  );
}

export async function removeVouch(id: OrgId, vouchId: VouchId): Promise<void> {
  unwrapV1<null>(
    await thetaApi.http.DELETE("/organisations/{id}/vouches/{vouchId}", { params: { path: { id, vouchId } } }),
  );
}

/** The invitation's page, before anybody signs in. */
export async function fetchPublicVouch(token: string): Promise<PublicVouch> {
  return dataOf(await thetaApi.http.GET("/organisation-vouches/token/{token}", { params: { path: { token } } }));
}

export async function acceptVouch(token: string): Promise<Schemas["VouchAccepted"]> {
  return dataOf(
    await thetaApi.http.POST("/organisation-vouches/token/{token}/accept", { params: { path: { token } } }),
  );
}

export async function registerWithVouch(
  token: string,
  body: { firstName: string; lastName: string; password: string },
): Promise<Schemas["Registration"]> {
  return dataOf(
    await thetaApi.http.POST("/organisation-vouches/token/{token}/registrations", { params: { path: { token } }, body }),
  );
}

import { useQuery } from "@tanstack/react-query";
import { MY_ORGANISATIONS_KEY, fetchMyOrganisations } from "@/lib/api/organisations";

/**
 * The organisations this person owns or is offered, and whether they may make
 * one (backend drizzle/0210). Off for an organisation's own account, which
 * owns none: pass `enabled: false` there.
 */
export function useMyOrganisations({ enabled }: { enabled: boolean }) {
  return useQuery({ queryKey: MY_ORGANISATIONS_KEY, queryFn: fetchMyOrganisations, enabled });
}

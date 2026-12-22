-- The title counterpart of 0233. A materialized trigram probe before source
-- checks; neither the indexed title nor any association leaves this function.
-- The caller repeats the live checks under RLS. Recheck the normalized live
-- title here too: even an authorized ID must not confirm a stale name.
CREATE FUNCTION public.search_title_hits(k text, term text, scope_id bigint)
RETURNS TABLE(source_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
ROWS 50
AS $$
  WITH viewer AS MATERIALIZED (
    SELECT public.app_current_user_id() AS id
  ), matches AS MATERIALIZED (
    SELECT d.source_id, d.title
    FROM public.search_documents d
    WHERE k IN ('user','group','event') AND (scope_id IS NULL OR k='event')
      AND length(btrim(term)) >= 3 AND public.search_fold(term) <> '' AND d.kind=k AND d.version=1
      AND d.title LIKE '%' || replace(replace(replace(public.search_fold(term),
          E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%'
  )
  -- groupListed: a shell visible by link or staff peek is not a listing.
  SELECT m.source_id FROM matches m
  JOIN public.groups g ON g.id=m.source_id
  CROSS JOIN viewer v
  WHERE k='group' AND g.deleted_at IS NULL AND g.system_role IS NULL AND public.search_fold(g.name)=m.title
    AND ((g.privacy_level <> 'secret_group' AND (g.parent_id IS NULL OR g.audience='open'
          OR public.app_user_in_group(g.parent_id,v.id))) OR public.app_is_effective_member(g.id))
  UNION ALL
  -- eventFindable, not simply eventVisible (an unlisted public URL isn't a hit).
  SELECT m.source_id FROM matches m
  JOIN public.events e ON e.id=m.source_id
  CROSS JOIN viewer v
  WHERE k='event' AND e.deleted_at IS NULL AND public.search_fold(e.title)=m.title
    AND (scope_id IS NULL OR (
      EXISTS (SELECT FROM public.event_groups eg WHERE eg.event_id=e.id AND eg.group_id=scope_id)
      AND (public.app_can_see_group_content(scope_id) OR scope_id IN (SELECT public.app_staff_peek_group_ids()))))
    AND (
      ((NOT e.is_private OR v.id IS NOT NULL) AND public.app_user_sees_event_groups(e.id,v.id,e.is_private))
      OR (NOT e.groupless AND e.invite_only AND public.app_user_is_invited(e.id,v.id))
      OR (e.groupless AND e.author_id=v.id)
      OR (NOT EXISTS (SELECT FROM public.event_removals r WHERE r.event_id=e.id AND r.user_id=v.id)
        AND (e.listed
          OR (e.groupless AND EXISTS (SELECT FROM public.event_editors ed WHERE ed.event_id=e.id AND ed.user_id=v.id))
          OR (NOT e.is_private AND public.app_event_is_public(e.id) AND EXISTS (
            SELECT FROM public.event_rsvps r WHERE r.event_id=e.id AND r.user_id=v.id AND r.status IN ('going','interested')))))
    )
  UNION ALL
  -- A shared group requires two direct active seats, not inherited membership.
  SELECT m.source_id FROM matches m
  JOIN public.users u ON u.id=m.source_id
  LEFT JOIN public.user_profiles up ON up.user_id=u.id
  JOIN public.users me ON me.id=public.app_current_user_id()
  WHERE k='user' AND u.id<>me.id AND public.search_fold(u.name)=m.title
    AND me.deleted_at IS NULL AND me.active AND NOT me.staged
    AND (me.suspended_till IS NULL OR me.suspended_till<now())
    AND u.deleted_at IS NULL AND u.active AND NOT u.staged AND NOT u.is_bot AND NOT u.is_organisation
    AND (u.suspended_till IS NULL OR u.suspended_till<now())
    AND NOT EXISTS (SELECT FROM public.dm_blocks b WHERE (b.user_id=me.id AND b.blocked_user_id=u.id)
      OR (b.user_id=u.id AND b.blocked_user_id=me.id))
    AND ((NOT me.review_account AND NOT u.review_account AND (
          coalesce(up.who_can_message,'everyone')='everyone' OR EXISTS (
            SELECT FROM public.contacts c WHERE c.user_a_id=least(me.id,u.id) AND c.user_b_id=greatest(me.id,u.id))))
      OR EXISTS (
        SELECT FROM public.memberships mine JOIN public.memberships peer USING (group_id)
        JOIN public.groups g ON g.id=mine.group_id
        WHERE mine.user_id=me.id AND peer.user_id=u.id AND mine.status='active' AND peer.status='active'
          AND g.deleted_at IS NULL AND g.system_role IS NULL AND public.app_can_see_group_content(g.id)))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.search_title_hits(text,text,bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.search_title_hits(text,text,bigint) TO theta_app;

-- The migration owner (BYPASSRLS, including FORCE RLS) can use @@ before
-- source checks. This function must therefore authorize even a direct call.
-- No staff/peek exception: search requires effective membership even for staff.
CREATE FUNCTION public.search_text_hits(q tsquery, term text, scope_id bigint, comments boolean)
RETURNS TABLE(source_id bigint, score numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH viewer_groups AS MATERIALIZED (
    SELECT em.group_id
    FROM public.effective_memberships em
    JOIN public.groups g ON g.id = em.group_id
    JOIN public.users u ON u.id = em.user_id
    WHERE em.user_id = public.app_current_user_id() AND em.is_content_visible
      AND u.deleted_at IS NULL AND (u.suspended_till IS NULL OR u.suspended_till < now())
      AND g.deleted_at IS NULL AND g.system_role IS NULL
      AND (scope_id IS NULL OR em.group_id = scope_id)
  ), matches AS MATERIALIZED (
    SELECT d.source_id, d.title, d.words, d.group_ids
    FROM public.search_documents d
    WHERE d.kind = CASE WHEN comments THEN 'comment' ELSE 'post' END
      AND d.version = 1 AND d.words @@ q
      AND d.group_ids && ARRAY(SELECT group_id FROM viewer_groups)
  ), authorized AS MATERIALIZED (
    SELECT m.source_id, m.title, m.words
    FROM matches m
    JOIN public.posts p ON p.id = m.source_id
    -- Never infer access from the index, even for a single-group document.
    JOIN viewer_groups vg ON vg.group_id = p.group_id
    WHERE m.group_ids = ARRAY[p.group_id]
      AND p.container_type = 'group' AND p.event_id IS NULL
      AND (p.parent_id IS NOT NULL) = comments
      AND p.deleted_at IS NULL AND p.hidden_at IS NULL
      AND (p.published_at IS NOT NULL OR p.author_id = public.app_current_user_id())
      AND (NOT comments OR EXISTS (
        -- A deleted intermediate reply is a tombstone; a deleted root isn't.
        -- UNION stops a malformed cycle without accepting it as a thread.
        WITH RECURSIVE visible(id) AS (
          SELECT p.parent_id
          UNION
          SELECT a.parent_id FROM public.posts a JOIN visible v ON v.id = a.id
          WHERE a.parent_id IS NOT NULL AND a.hidden_at IS NULL
            AND a.container_type = 'group' AND a.group_id = p.group_id
            AND (a.published_at IS NOT NULL OR a.author_id = public.app_current_user_id())
        )
        SELECT FROM visible v JOIN public.posts root ON root.id = v.id
        WHERE root.parent_id IS NULL AND root.container_type = 'group'
          AND root.group_id = p.group_id AND root.event_id IS NULL
          AND root.deleted_at IS NULL AND root.hidden_at IS NULL
          AND (root.published_at IS NOT NULL OR root.author_id = public.app_current_user_id())
      ))
  ), pattern AS (
    SELECT public.search_fold(term) AS literal,
      replace(replace(replace(public.search_fold(term), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') AS escaped
  )
  SELECT a.source_id, round((CASE
      WHEN a.title = pattern.literal THEN 1.1
      WHEN a.title LIKE pattern.escaped || '%' THEN 1.0
      WHEN a.title LIKE '%' || pattern.escaped || '%' THEN 0.6
      ELSE 0.3 + 0.2 * ts_rank(a.words, q, 32) END)::numeric, 6)
  FROM authorized a CROSS JOIN pattern
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.search_text_hits(tsquery, text, bigint, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.search_text_hits(tsquery, text, bigint, boolean) TO theta_app;

-- Preserve already indexed documents and checkpoints. Replace scope rows with
-- a canonical array. Global-only is SQL NULL, never an empty array or {NULL}.
LOCK TABLE search_documents, search_document_groups IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DROP TRIGGER search_scope_required ON search_documents;--> statement-breakpoint
DROP TRIGGER search_scope_changed ON search_document_groups;--> statement-breakpoint
DROP FUNCTION check_search_scope();--> statement-breakpoint
ALTER TABLE search_documents ADD COLUMN group_ids bigint[];--> statement-breakpoint
UPDATE search_documents d SET group_ids=s.ids FROM (
  SELECT kind,source_id,array_agg(group_id ORDER BY group_id) AS ids
  FROM search_document_groups WHERE group_id IS NOT NULL GROUP BY kind,source_id
) s WHERE d.kind=s.kind AND d.source_id=s.source_id;--> statement-breakpoint
ALTER TABLE search_documents ADD CONSTRAINT search_scope_kind CHECK (
  CASE WHEN group_ids IS NULL THEN kind IN ('user','event')
    ELSE array_ndims(group_ids) = 1 AND cardinality(group_ids) > 0
      AND array_position(group_ids, NULL) IS NULL AND CASE kind
        WHEN 'group' THEN group_ids = ARRAY[source_id]
        WHEN 'event' THEN true
        ELSE kind IN ('post','comment') AND cardinality(group_ids) = 1 END END
);--> statement-breakpoint
DROP INDEX search_words_idx;--> statement-breakpoint
CREATE INDEX search_scope_words_idx ON search_documents USING gin(group_ids, words);--> statement-breakpoint
-- A reader of an event may not see every hosting group. Do not expose the
-- array to theta_app, even on a document it can otherwise read.
REVOKE SELECT ON search_documents FROM theta_app;--> statement-breakpoint
GRANT SELECT(kind,source_id,title,body,words,sort_at,version) ON search_documents TO theta_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION refresh_search_document(k text, sid bigint) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('search:' || CASE WHEN k='comment' THEN 'post' ELSE k END || ':' || sid,0));
  SELECT * INTO r FROM search_expected(k,sid);
  IF NOT FOUND THEN
    DELETE FROM search_documents WHERE kind=k AND source_id=sid;
    RETURN;
  END IF;
  INSERT INTO search_documents AS d(kind,source_id,title,body,words,sort_at,version,group_ids)
    VALUES(k,sid,r.title,r.body,r.words,r.sort_at,r.version,nullif(r.scopes,ARRAY[NULL::bigint]))
    ON CONFLICT(kind,source_id) DO UPDATE SET title=r.title,body=r.body,words=r.words,
      sort_at=r.sort_at,version=r.version,group_ids=excluded.group_ids
    WHERE (d.title,d.body,d.words,d.sort_at,d.version,d.group_ids) IS DISTINCT FROM
          (r.title,r.body,r.words,r.sort_at,r.version,excluded.group_ids);
END $$;--> statement-breakpoint
DROP TABLE search_document_groups;

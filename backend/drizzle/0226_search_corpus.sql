-- Only the maintenance role and the source triggers write these tables. Never
-- grant the application a definer function that returns arbitrary indexed text.
CREATE TABLE search_documents (
  kind text NOT NULL, source_id bigint NOT NULL, title text NOT NULL, body text NOT NULL,
  words tsvector NOT NULL, sort_at timestamptz NOT NULL, version integer NOT NULL,
  CONSTRAINT search_documents_kind_source_id_pk PRIMARY KEY (kind, source_id)
);--> statement-breakpoint
CREATE TABLE search_document_groups (
  kind text NOT NULL, source_id bigint NOT NULL, group_id bigint,
  CONSTRAINT search_scope_document_fk FOREIGN KEY (kind, source_id)
    REFERENCES search_documents(kind, source_id) ON DELETE CASCADE,
  CONSTRAINT search_scope_kind CHECK ((kind='user' AND group_id IS NULL) OR kind='event'
    OR (kind IN ('group','post','comment') AND group_id IS NOT NULL))
);--> statement-breakpoint
CREATE TABLE search_checkpoints (
  kind text NOT NULL, version integer NOT NULL, high bigint NOT NULL, last_id bigint NOT NULL,
  CONSTRAINT search_checkpoints_kind_version_pk PRIMARY KEY(kind, version)
);--> statement-breakpoint
CREATE UNIQUE INDEX search_scope_idx ON search_document_groups(kind, source_id, group_id);--> statement-breakpoint
CREATE UNIQUE INDEX search_global_idx ON search_document_groups(kind, source_id) WHERE group_id IS NULL;--> statement-breakpoint
CREATE INDEX search_by_group_idx ON search_document_groups(group_id, kind, source_id);--> statement-breakpoint
CREATE INDEX search_words_idx ON search_documents USING gin(words);--> statement-breakpoint
CREATE INDEX search_title_trgm_idx ON search_documents USING gin(title gin_trgm_ops);--> statement-breakpoint
REVOKE ALL ON search_documents, search_document_groups, search_checkpoints FROM theta_app, PUBLIC;--> statement-breakpoint
ALTER TABLE search_checkpoints ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE search_documents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE search_document_groups ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON search_documents, search_document_groups TO theta_app;--> statement-breakpoint
-- Backstop for direct reads. The query also applies the stricter listing,
-- block, ancestor, publication and membership rules before its page cut.
CREATE POLICY search_read ON search_documents FOR SELECT TO theta_app USING (
  CASE kind
    WHEN 'group' THEN EXISTS (SELECT FROM groups g WHERE g.id=source_id AND g.deleted_at IS NULL
      AND (g.privacy_level <> 'secret_group' OR app_is_effective_member(g.id)))
    WHEN 'event' THEN EXISTS (SELECT FROM events e WHERE e.id=source_id AND e.deleted_at IS NULL)
    WHEN 'user' THEN app_current_user_id() IS NOT NULL AND source_id <> app_current_user_id()
      AND EXISTS (SELECT FROM users u WHERE u.id=source_id AND u.active AND NOT u.staged
        AND NOT u.is_bot AND NOT u.is_organisation AND u.deleted_at IS NULL
        AND (u.suspended_till IS NULL OR u.suspended_till < now()))
      AND NOT EXISTS (SELECT FROM dm_blocks b WHERE
        (b.user_id=app_current_user_id() AND b.blocked_user_id=source_id) OR
        (b.blocked_user_id=app_current_user_id() AND b.user_id=source_id))
    ELSE EXISTS (SELECT FROM posts p WHERE p.id=source_id AND p.deleted_at IS NULL
      AND p.hidden_at IS NULL AND p.container_type='group' AND app_is_effective_member(p.group_id))
  END
);--> statement-breakpoint
CREATE POLICY search_scope_read ON search_document_groups FOR SELECT TO theta_app USING (
  EXISTS (SELECT FROM search_documents d WHERE d.kind=search_document_groups.kind
    AND d.source_id=search_document_groups.source_id)
  AND (group_id IS NULL OR kind <> 'event' OR app_can_see_group_content(group_id))
);--> statement-breakpoint
-- Use one canonical form on both sides. Decompose accents but keep the ring
-- on a Danish å (including a decomposed spelling). æ and ø do not decompose.
CREATE FUNCTION search_fold(s text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT regexp_replace(replace(normalize(lower(normalize(s, NFC)), NFD), U&'a\030A', 'å'),
                        U&'[\0300-\036F]', '', 'g')
$$;--> statement-breakpoint
CREATE FUNCTION search_plain(s text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT replace(replace(replace(replace(replace(replace(
    regexp_replace(regexp_replace(s, '</(p|div|li|h[1-6]|blockquote|tr)>|<br\s*/?>', ' ', 'gi'), '<[^>]*>', '', 'g'),
    '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&nbsp;', ' '), '&amp;', '&')
$$;--> statement-breakpoint
-- Empty input means remove. Scope is independent of viewer and wall clock.
-- This is also the read-only oracle used by the reconciliation tool.
CREATE FUNCTION search_expected(k text, sid bigint)
RETURNS TABLE(title text, body text, words tsvector, sort_at timestamptz, version int, scopes bigint[])
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  body := '';
  CASE k
    WHEN 'user' THEN
      SELECT u.name,u.created_at,ARRAY[NULL::bigint] INTO title,sort_at,scopes FROM users u
      WHERE u.id=sid AND u.deleted_at IS NULL AND u.active AND NOT u.staged AND NOT u.is_bot AND NOT u.is_organisation;
    WHEN 'group' THEN
      SELECT g.name,g.created_at,ARRAY[g.id] INTO title,sort_at,scopes FROM groups g WHERE g.id=sid AND g.deleted_at IS NULL;
    WHEN 'event' THEN
      SELECT e.title,e.created_at,ARRAY(SELECT eg.group_id FROM event_groups eg WHERE eg.event_id=e.id ORDER BY eg.group_id)
        INTO title,sort_at,scopes FROM events e WHERE e.id=sid AND e.deleted_at IS NULL;
      IF cardinality(scopes)=0 AND EXISTS (SELECT FROM events WHERE id=sid AND groupless) THEN
        scopes := ARRAY[NULL::bigint];
      END IF;
    WHEN 'post','comment' THEN
      SELECT coalesce(p.title,''),search_plain(p.body_html),p.created_at,ARRAY[p.group_id]
        INTO title,body,sort_at,scopes FROM posts p WHERE p.id=sid AND p.container_type='group'
        AND (p.parent_id IS NULL)=(k='post') AND p.event_id IS NULL AND p.deleted_at IS NULL AND p.hidden_at IS NULL;
      IF k='comment' AND scopes IS NOT NULL THEN
        WITH RECURSIVE ancestors AS (
          SELECT p.id,p.parent_id,p.group_id FROM posts p WHERE p.id=sid
          UNION SELECT p.id,p.parent_id,p.group_id FROM posts p JOIN ancestors a ON p.id=a.parent_id
        ) SELECT ARRAY[a.group_id] INTO scopes FROM ancestors a WHERE a.parent_id IS NULL;
      END IF;
  END CASE;
  IF coalesce(cardinality(scopes),0)=0 THEN RETURN; END IF;
  version := 1;
  title := search_fold(coalesce(title,'')); body := search_fold(body);
  -- Keep the existing Danish stop-word policy. The query also probes the
  -- literal prefix against these lexemes (e.g. 'da' in 'Danmark').
  words := setweight(to_tsvector('danish',title),'A') || setweight(to_tsvector('danish',body),'B');
  RETURN NEXT;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION search_expected(text,bigint) FROM PUBLIC, theta_app;--> statement-breakpoint
CREATE FUNCTION refresh_search_document(k text, sid bigint) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  -- A post changing kind shares its lock with its former identity. Fetch the
  -- source in a NEW statement after waiting, including when no document exists.
  PERFORM pg_advisory_xact_lock(hashtextextended('search:' || CASE WHEN k='comment' THEN 'post' ELSE k END || ':' || sid,0));
  SELECT * INTO r FROM search_expected(k,sid);
  IF NOT FOUND THEN
    DELETE FROM search_documents WHERE kind=k AND source_id=sid;
    RETURN;
  END IF;
  INSERT INTO search_documents AS d VALUES(k,sid,r.title,r.body,r.words,r.sort_at,r.version)
    ON CONFLICT(kind,source_id) DO UPDATE SET title=r.title,body=r.body,words=r.words,sort_at=r.sort_at,version=r.version
    WHERE (d.title,d.body,d.words,d.sort_at,d.version) IS DISTINCT FROM (r.title,r.body,r.words,r.sort_at,r.version);
  DELETE FROM search_document_groups s WHERE s.kind=k AND s.source_id=sid
    AND NOT EXISTS (SELECT FROM unnest(r.scopes) v WHERE v IS NOT DISTINCT FROM s.group_id);
  INSERT INTO search_document_groups SELECT k,sid,v FROM unnest(r.scopes) v ON CONFLICT DO NOTHING;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION refresh_search_document(text,bigint) FROM PUBLIC, theta_app;--> statement-breakpoint
-- Deferred because scopes can be replaced in either order. The only writer
-- reconciles the complete set; validate both the old and new identity on moves.
CREATE FUNCTION check_search_scope() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE k text; sid bigint;
BEGIN
  FOR k,sid IN SELECT DISTINCT x.kind,x.source_id FROM (VALUES (OLD.kind,OLD.source_id),(NEW.kind,NEW.source_id)) x(kind,source_id) LOOP
    IF EXISTS (SELECT FROM search_documents WHERE kind=k AND source_id=sid) AND NOT EXISTS (
      SELECT FROM search_document_groups WHERE kind=k AND source_id=sid
      HAVING count(*)>0 AND (count(group_id)=count(*) OR (count(*)=1 AND count(group_id)=0))
    ) THEN RAISE EXCEPTION 'missing or mixed search scopes' USING ERRCODE='23514'; END IF;
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER search_scope_required AFTER INSERT OR UPDATE ON search_documents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_search_scope();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER search_scope_changed AFTER INSERT OR UPDATE OR DELETE ON search_document_groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_search_scope();--> statement-breakpoint
CREATE FUNCTION maintain_search_document() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE sid bigint; child bigint; k text := TG_ARGV[0];
BEGIN
  IF TG_TABLE_NAME='event_groups' THEN
    FOR sid IN SELECT DISTINCT v FROM unnest(ARRAY[OLD.event_id,NEW.event_id]) v WHERE v IS NOT NULL ORDER BY v LOOP
      PERFORM refresh_search_document('event',sid);
    END LOOP;
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='posts' THEN
    -- Coordinate attachment/reparenting with moves before reading descendants.
    IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
      IF NEW.parent_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('search:post:' || NEW.parent_id,0));
      END IF;
    END IF;
    IF TG_OP<>'INSERT' AND OLD.parent_id IS NOT NULL THEN k := 'comment'; END IF;
    IF TG_OP='UPDATE' AND (OLD.parent_id IS NULL)<>(NEW.parent_id IS NULL) THEN
      PERFORM refresh_search_document(k,OLD.id);
    END IF;
    IF TG_OP<>'DELETE' THEN k := CASE WHEN NEW.parent_id IS NULL THEN 'post' ELSE 'comment' END; END IF;
  END IF;
  IF TG_OP='UPDATE' AND OLD.id<>NEW.id THEN PERFORM refresh_search_document(k,OLD.id); END IF;
  PERFORM refresh_search_document(k,coalesce(NEW.id,OLD.id));
  IF TG_TABLE_NAME='posts' AND TG_OP='UPDATE' THEN
    IF (OLD.group_id,OLD.parent_id) IS DISTINCT FROM (NEW.group_id,NEW.parent_id) THEN
      FOR child IN WITH RECURSIVE children AS (
        SELECT id FROM posts WHERE parent_id=NEW.id UNION SELECT p.id FROM posts p JOIN children c ON p.parent_id=c.id
      ) SELECT id FROM children ORDER BY id LOOP
        PERFORM refresh_search_document('comment',child);
      END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION maintain_search_document() FROM PUBLIC, theta_app;--> statement-breakpoint
CREATE TRIGGER search_users AFTER INSERT OR UPDATE OF id,first_name,last_name,active,staged,is_bot,is_organisation,deleted_at,created_at OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION maintain_search_document('user');--> statement-breakpoint
CREATE TRIGGER search_groups AFTER INSERT OR UPDATE OF id,name,deleted_at,created_at OR DELETE ON groups
  FOR EACH ROW EXECUTE FUNCTION maintain_search_document('group');--> statement-breakpoint
CREATE TRIGGER search_events AFTER INSERT OR UPDATE OF id,title,deleted_at,groupless,created_at OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION maintain_search_document('event');--> statement-breakpoint
CREATE TRIGGER search_event_groups AFTER INSERT OR UPDATE OF event_id,group_id OR DELETE ON event_groups
  FOR EACH ROW EXECUTE FUNCTION maintain_search_document('event');--> statement-breakpoint
CREATE TRIGGER search_posts AFTER INSERT OR UPDATE OF id,title,body_html,parent_id,group_id,container_type,event_id,hidden_at,deleted_at,created_at OR DELETE ON posts
  FOR EACH ROW EXECUTE FUNCTION maintain_search_document('post');

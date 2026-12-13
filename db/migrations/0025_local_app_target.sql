-- Desktop-app audits (target_kind=local_app) and the blocked_on_human handoff.
-- Idempotent: fresh databases already have the columns from schema.sql.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS target_kind TEXT NOT NULL DEFAULT 'web';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS human_block JSONB;

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_target_kind_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_target_kind_check
    CHECK (target_kind IN ('web', 'local_app'));

-- Column checks created by older schema.sql builds do not list blocked_on_human.
-- Replace only a status check that is still missing that value.
DO $$
DECLARE r record;
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'tasks'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%blocked_on_human%'
    ) THEN
        RETURN;
    END IF;
    FOR r IN
        SELECT con.conname
        FROM pg_constraint con
        WHERE con.conrelid = 'tasks'::regclass
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%''running''%'
          AND pg_get_constraintdef(con.oid) ILIKE '%''paused''%'
          AND pg_get_constraintdef(con.oid) NOT ILIKE '%blocked_on_human%'
    LOOP
        EXECUTE format('ALTER TABLE tasks DROP CONSTRAINT %I', r.conname);
    END LOOP;
    ALTER TABLE tasks ADD CONSTRAINT tasks_status_check
        CHECK (status IN ('created','running','paused','done','failed','timeout','blocked_on_human'));
END $$;

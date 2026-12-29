-- Keep the membership and resend timestamp after the last delivery is purged.
ALTER TABLE core.team_invitations
    DROP CONSTRAINT team_invitations_job_id_fkey,
    ADD CONSTRAINT team_invitations_job_id_fkey
        FOREIGN KEY (job_id) REFERENCES auth.invitation_deliveries(id) ON DELETE SET NULL;

CREATE INDEX team_invitations_job_idx ON core.team_invitations(job_id)
    WHERE job_id IS NOT NULL;

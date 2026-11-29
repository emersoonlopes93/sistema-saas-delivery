BEGIN;
ALTER TABLE public.payment_release_report_jobs
 ADD COLUMN provider_report_id text,
 ADD COLUMN provider_report_status text,
 ADD COLUMN period_timezone text,
 ADD COLUMN creation_outcome text NOT NULL DEFAULT 'unknown' CHECK(creation_outcome IN ('not_submitted','accepted','rejected','unknown')),
 ADD COLUMN diagnostic jsonb CHECK(octet_length(diagnostic::text)<=4096);
ALTER TABLE public.payment_release_report_job_events ADD COLUMN diagnostic jsonb;
CREATE OR REPLACE FUNCTION public.audit_release_report_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 INSERT INTO public.payment_release_report_job_events(job_id,tenant_id,store_id,status,attempt,error_code,diagnostic)
 VALUES(NEW.id,NEW.tenant_id,NEW.store_id,NEW.status,NEW.attempts,NEW.last_error,NEW.diagnostic);
 RETURN NEW;
END $$;
CREATE FUNCTION public.finish_release_report_job_v2(p_id uuid,p_token uuid,p_status text,p_task text DEFAULT NULL,p_file text DEFAULT NULL,p_error text DEFAULT NULL,p_report uuid DEFAULT NULL,p_details jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.payment_release_report_jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.payment_release_report_jobs WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR p_token IS NULL OR j.lease_token IS NULL OR j.lease_until IS NULL OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'stale_report_lease'; END IF;
 UPDATE public.payment_release_report_jobs SET
 provider_report_id=COALESCE(p_details->>'reportId',provider_report_id),
 provider_report_status=COALESCE(p_details->>'reportStatus',provider_report_status),
 creation_outcome=COALESCE(p_details->>'creationOutcome',creation_outcome),
 diagnostic=COALESCE(p_details->'diagnostic',diagnostic) WHERE id=p_id;
 RETURN public.finish_release_report_job(p_id,p_token,p_status,p_task,p_file,p_error,p_report);
END $$;
REVOKE ALL ON FUNCTION public.finish_release_report_job_v2(uuid,uuid,text,text,text,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_release_report_job_v2(uuid,uuid,text,text,text,text,uuid,jsonb) TO service_role;
CREATE FUNCTION public.retry_rejected_release_report_job(p_id uuid,p_tenant uuid,p_store uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.payment_release_report_jobs SET status='queued',attempts=0,next_attempt_at=clock_timestamp(),creation_outcome='not_submitted',last_error=NULL
 WHERE id=p_id AND tenant_id=p_tenant AND store_id=p_store AND status='failed'
 AND creation_outcome IN ('not_submitted','rejected') AND provider_task_id IS NULL AND provider_report_id IS NULL
 AND (lease_until IS NULL OR lease_until<=clock_timestamp());
 IF NOT FOUND THEN RAISE EXCEPTION 'creation_not_proven_rejected'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.retry_rejected_release_report_job(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.retry_rejected_release_report_job(uuid,uuid,uuid) TO service_role;
COMMIT;

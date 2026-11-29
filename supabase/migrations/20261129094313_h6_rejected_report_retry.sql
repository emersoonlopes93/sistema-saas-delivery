BEGIN;
CREATE OR REPLACE FUNCTION public.retry_rejected_release_report_job(p_id uuid,p_tenant uuid,p_store uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.payment_release_report_jobs%ROWTYPE; last_submission bigint; rejection bigint;
BEGIN
 SELECT * INTO j FROM public.payment_release_report_jobs WHERE id=p_id AND tenant_id=p_tenant AND store_id=p_store FOR UPDATE;
 IF NOT FOUND OR j.status NOT IN ('failed','unknown') OR j.creation_outcome NOT IN ('not_submitted','rejected')
 OR j.provider_task_id IS NOT NULL OR j.provider_report_id IS NOT NULL OR j.report_id IS NOT NULL OR j.file_name IS NOT NULL
 OR j.lease_until>clock_timestamp() OR (j.lease_token IS NOT NULL AND j.lease_until IS NULL) THEN RAISE EXCEPTION 'creation_not_proven_rejected'; END IF;
 SELECT max(id) INTO last_submission FROM public.payment_release_report_job_events WHERE job_id=j.id AND tenant_id=p_tenant AND store_id=p_store AND status='submitting';
 IF j.creation_outcome='rejected' THEN
  SELECT max(id) INTO rejection FROM public.payment_release_report_job_events WHERE job_id=j.id AND tenant_id=p_tenant AND store_id=p_store
   AND status='failed' AND error_code='report_create_failed' AND diagnostic->>'stage'='create' AND diagnostic->>'creationOutcome'='rejected' AND diagnostic->>'httpStatus' IN ('400','401','403','422') AND id>COALESCE(last_submission,0);
  IF rejection IS NULL THEN RAISE EXCEPTION 'creation_not_proven_rejected'; END IF;
 ELSE
  IF last_submission IS NOT NULL THEN RAISE EXCEPTION 'creation_not_proven_rejected'; END IF;
 END IF;
 UPDATE public.payment_release_report_jobs SET status='queued',attempts=0,next_attempt_at=clock_timestamp(),creation_outcome='not_submitted',last_error=NULL,lease_token=NULL,lease_until=NULL WHERE id=j.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.retry_rejected_release_report_job(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.retry_rejected_release_report_job(uuid,uuid,uuid) TO service_role;
COMMIT;

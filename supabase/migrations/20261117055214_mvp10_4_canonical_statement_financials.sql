-- #33: no historical DELETE/UPDATE. Canonical reads exclude only the legacy
-- materialization of an XLSX component already represented by documentary keys.
-- Rollback: stop recovery worker, drop triggers/functions/view/queue. Original
-- entries, revisions, reconciliation audit and bank-evidence rules remain intact.
BEGIN;

CREATE VIEW public.marketplace_effective_settlement_entries
WITH (security_invoker = true) AS
SELECT e.* FROM public.marketplace_settlement_entries e
WHERE e.is_effective AND e.review_status = 'verified'
AND NOT (
  e.logical_entry_key IS NULL AND e.source = 'official_statement_import'
  AND e.entry_trust_level='user_uploaded_validated_layout'
  AND e.idempotency_hash=encode(pg_catalog.sha256(convert_to(
    e.tenant_id::text||'|'||e.store_id::text||'|'||e.provider||'|'||e.external_order_id||'|'||
    e.statement_ref||'|'||e.document_revision::text||'|'||e.component_type||'|'||e.amount_cents::text,'UTF8')),'hex')
  AND EXISTS (
    SELECT 1 FROM public.marketplace_settlement_statements s
    WHERE s.id=e.statement_id AND s.tenant_id=e.tenant_id AND s.store_id=e.store_id
      AND s.provider=e.provider AND s.trust_level='user_uploaded_validated_layout'
  )
  AND EXISTS (
    SELECT 1 FROM public.marketplace_settlement_entries k
    WHERE k.tenant_id=e.tenant_id AND k.store_id=e.store_id AND k.provider=e.provider
      AND k.statement_id=e.statement_id AND k.external_order_id=e.external_order_id
      AND k.component_type=e.component_type AND k.logical_entry_key IS NOT NULL
      AND k.source=e.source AND k.entry_trust_level=e.entry_trust_level
  )
);
REVOKE ALL ON public.marketplace_effective_settlement_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.marketplace_effective_settlement_entries TO service_role;

CREATE FUNCTION public.prevent_xlsx_reconciliation_materialization() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.logical_entry_key IS NULL AND NEW.source='official_statement_import'
    AND NEW.entry_trust_level='user_uploaded_validated_layout'
    AND NEW.idempotency_hash=encode(pg_catalog.sha256(convert_to(
      NEW.tenant_id::text||'|'||NEW.store_id::text||'|'||NEW.provider||'|'||NEW.external_order_id||'|'||
      NEW.statement_ref||'|'||NEW.document_revision::text||'|'||NEW.component_type||'|'||NEW.amount_cents::text,'UTF8')),'hex')
    AND EXISTS (SELECT 1 FROM public.marketplace_settlement_statements s
      WHERE s.id=NEW.statement_id AND s.tenant_id=NEW.tenant_id AND s.store_id=NEW.store_id
        AND s.provider=NEW.provider AND s.trust_level='user_uploaded_validated_layout')
    AND EXISTS (SELECT 1 FROM public.marketplace_settlement_entries k
      WHERE k.tenant_id=NEW.tenant_id AND k.store_id=NEW.store_id AND k.provider=NEW.provider
        AND k.statement_id=NEW.statement_id AND k.external_order_id=NEW.external_order_id
        AND k.component_type=NEW.component_type AND k.logical_entry_key IS NOT NULL
        AND k.source=NEW.source AND k.entry_trust_level=NEW.entry_trust_level)
  THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.prevent_xlsx_reconciliation_materialization() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER prevent_xlsx_reconciliation_materialization BEFORE INSERT
ON public.marketplace_settlement_entries FOR EACH ROW
EXECUTE FUNCTION public.prevent_xlsx_reconciliation_materialization();

CREATE TABLE public.marketplace_statement_recovery (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL, provider text NOT NULL,
  external_order_id text NOT NULL, attempts integer NOT NULL DEFAULT 0,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','completed','review_required')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,store_id,provider,external_order_id),
  FOREIGN KEY (tenant_id,store_id) REFERENCES public.stores(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE public.marketplace_statement_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketplace_statement_recovery FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.marketplace_statement_recovery TO service_role;
CREATE INDEX marketplace_statement_recovery_pending ON public.marketplace_statement_recovery(next_retry_at) WHERE state='pending';

CREATE FUNCTION public.queue_marketplace_statement_recovery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_provider text; v_external text;
BEGIN
  IF TG_TABLE_NAME='orders' THEN
    v_provider:=NEW.external_provider; v_external:=NEW.external_order_id;
    IF NOT EXISTS(SELECT 1 FROM public.marketplace_settlement_entries e
      WHERE e.tenant_id=NEW.tenant_id AND e.store_id=NEW.store_id AND e.provider=v_provider
        AND e.external_order_id=v_external AND e.logical_entry_key IS NOT NULL) THEN RETURN NEW; END IF;
  ELSE
    v_provider:=NEW.provider; v_external:=NEW.external_order_id;
    IF NEW.logical_entry_key IS NULL OR NOT EXISTS(SELECT 1 FROM public.orders o
      WHERE o.tenant_id=NEW.tenant_id AND o.store_id=NEW.store_id AND o.external_provider=v_provider
        AND o.external_order_id=v_external) THEN RETURN NEW; END IF;
  END IF;
  IF v_provider IS NULL OR v_external IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.marketplace_statement_recovery(tenant_id,store_id,provider,external_order_id)
    VALUES(NEW.tenant_id,NEW.store_id,v_provider,v_external)
    ON CONFLICT(tenant_id,store_id,provider,external_order_id) DO UPDATE
      SET state='pending',next_retry_at=now(),updated_at=now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.queue_marketplace_statement_recovery() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER queue_statement_order AFTER INSERT OR UPDATE OF external_order_id ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.queue_marketplace_statement_recovery();
CREATE TRIGGER queue_statement_entry AFTER INSERT OR UPDATE OF is_effective ON public.marketplace_settlement_entries
FOR EACH ROW EXECUTE FUNCTION public.queue_marketplace_statement_recovery();

-- No historical backfill on application. New order/import/revision events enqueue
-- work durably. Row locks fence concurrent workers; each item is transactional.
CREATE FUNCTION public.recover_marketplace_statement_orders(
  p_limit integer DEFAULT 25, p_tenant_id uuid DEFAULT NULL,
  p_store_id uuid DEFAULT NULL, p_external_order_id text DEFAULT NULL, p_provider text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q record; v_order record; s record; payload jsonb; result jsonb;
  processed integer:=0; failed integer:=0; review_required integer:=0; rejected boolean;
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>100 OR (p_tenant_id IS NULL)<>(p_store_id IS NULL)
    OR (p_external_order_id IS NOT NULL AND p_tenant_id IS NULL)
    OR (p_provider IS NOT NULL AND p_provider NOT IN ('99food','ifood')) THEN
    RAISE EXCEPTION 'invalid_recovery_scope';
  END IF;
  IF p_external_order_id IS NOT NULL THEN
    INSERT INTO public.marketplace_statement_recovery(tenant_id,store_id,provider,external_order_id)
      SELECT x.tenant_id,x.store_id,x.external_provider,x.external_order_id FROM public.orders x
        WHERE x.tenant_id=p_tenant_id AND x.store_id=p_store_id AND x.external_order_id=p_external_order_id
          AND (p_provider IS NULL OR x.external_provider=p_provider)
          AND EXISTS(SELECT 1 FROM public.marketplace_settlement_entries e WHERE e.tenant_id=x.tenant_id
            AND e.store_id=x.store_id AND e.provider=x.external_provider AND e.external_order_id=x.external_order_id
            AND e.logical_entry_key IS NOT NULL)
      ON CONFLICT(tenant_id,store_id,provider,external_order_id) DO UPDATE SET state='pending',next_retry_at=now();
  END IF;
  FOR q IN SELECT * FROM public.marketplace_statement_recovery r
    WHERE state='pending' AND next_retry_at<=now()
      AND (p_tenant_id IS NULL OR (r.tenant_id=p_tenant_id AND r.store_id=p_store_id))
      AND (p_external_order_id IS NULL OR r.external_order_id=p_external_order_id)
      AND (p_provider IS NULL OR r.provider=p_provider)
    ORDER BY next_retry_at,tenant_id,store_id,provider,external_order_id
    LIMIT p_limit FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      SELECT * INTO STRICT v_order FROM public.orders x WHERE x.tenant_id=q.tenant_id
        AND x.store_id=q.store_id AND x.external_provider=q.provider AND x.external_order_id=q.external_order_id;
      SELECT st.* INTO s FROM public.marketplace_effective_settlement_entries e
        JOIN public.marketplace_settlement_statements st ON st.id=e.statement_id
        WHERE e.tenant_id=q.tenant_id AND e.store_id=q.store_id AND e.provider=q.provider
          AND e.external_order_id=q.external_order_id AND e.logical_entry_key IS NOT NULL
          AND st.trust_level='user_uploaded_validated_layout'
        ORDER BY e.created_at DESC,e.id DESC LIMIT 1;
      IF s.id IS NULL THEN
        review_required:=review_required+1;
        UPDATE public.marketplace_statement_recovery SET state='review_required',updated_at=now()
          WHERE tenant_id=q.tenant_id AND store_id=q.store_id AND provider=q.provider AND external_order_id=q.external_order_id;
        CONTINUE;
      END IF;
      SELECT jsonb_strip_nulls(jsonb_build_object(
        'source','official_statement_import','statementId',s.id,'statementRef',s.statement_ref,
        'documentRevision',s.document_revision,
        'demonstratedPayoutCents',sum(e.amount_cents) FILTER(WHERE e.component_type IN ('demonstrated_payout','refund')),
        'paymentProcessingFeeCents',sum(e.amount_cents) FILTER(WHERE e.component_type='payment_processing_fee'),
        'logisticsCostCents',sum(e.amount_cents) FILTER(WHERE e.component_type='logistics_cost')
      )) INTO payload FROM public.marketplace_effective_settlement_entries e
        JOIN public.marketplace_settlement_statements st ON st.id=e.statement_id
        WHERE e.tenant_id=q.tenant_id AND e.store_id=q.store_id AND e.provider=q.provider
          AND e.external_order_id=q.external_order_id AND e.logical_entry_key IS NOT NULL
          AND st.trust_level='user_uploaded_validated_layout';
      result:=public.reconcile_external_order_financials(q.tenant_id,q.store_id,q.provider,q.external_order_id,payload);
      IF result->>'orderId' IS DISTINCT FROM v_order.id::text THEN RAISE EXCEPTION 'invalid_reconciliation_result'; END IF;
      SELECT coalesce(bool_or(value LIKE 'rejected_%'),false) INTO rejected
        FROM jsonb_each_text(result->'decisions');
      IF rejected THEN review_required:=review_required+1; END IF;
      UPDATE public.marketplace_settlement_entries SET order_id=v_order.id
        WHERE tenant_id=q.tenant_id AND store_id=q.store_id AND provider=q.provider
          AND external_order_id=q.external_order_id AND order_id IS NULL AND logical_entry_key IS NOT NULL;
      UPDATE public.marketplace_statement_recovery SET state=CASE WHEN rejected THEN 'review_required' ELSE 'completed' END,
        attempts=attempts+1,updated_at=now()
        WHERE tenant_id=q.tenant_id AND store_id=q.store_id AND provider=q.provider AND external_order_id=q.external_order_id;
      -- Refresh document presentation, never the immutable completed-session result.
      WITH stats AS (
        SELECT e.statement_id,
          count(DISTINCT e.external_order_id) FILTER(WHERE o.id IS NOT NULL AND r.state='completed') AS reconciled,
          count(DISTINCT e.external_order_id) FILTER(WHERE o.id IS NULL) AS unmatched,
          bool_or(e.review_status<>'verified' OR coalesce(r.state='review_required',false)) AS needs_review,
          bool_or(o.id IS NOT NULL AND coalesce(r.state<>'completed',true)) AS pending
        FROM public.marketplace_settlement_entries e
        LEFT JOIN public.orders o ON o.tenant_id=e.tenant_id AND o.store_id=e.store_id
          AND o.external_provider=e.provider AND o.external_order_id=e.external_order_id
        LEFT JOIN public.marketplace_statement_recovery r ON r.tenant_id=e.tenant_id AND r.store_id=e.store_id
          AND r.provider=e.provider AND r.external_order_id=e.external_order_id
        WHERE e.tenant_id=q.tenant_id AND e.store_id=q.store_id AND e.provider=q.provider
          AND e.logical_entry_key IS NOT NULL AND e.statement_id IN (
            SELECT x.statement_id FROM public.marketplace_settlement_entries x WHERE x.tenant_id=q.tenant_id
              AND x.store_id=q.store_id AND x.provider=q.provider AND x.external_order_id=q.external_order_id)
        GROUP BY e.statement_id
      )
      UPDATE public.marketplace_settlement_statements st
        SET status=CASE WHEN stats.unmatched>0 OR stats.needs_review OR stats.pending THEN 'partially_reconciled' ELSE 'reconciled' END,
          metadata_sanitized=coalesce(st.metadata_sanitized,'{}'::jsonb)||jsonb_build_object(
            'reconciledOrdersCount',stats.reconciled,'unmatchedOrdersCount',stats.unmatched)
        FROM stats WHERE st.id=stats.statement_id AND st.tenant_id=q.tenant_id AND st.store_id=q.store_id AND st.status<>'superseded';
      processed:=processed+1;
    EXCEPTION WHEN OTHERS THEN
      RAISE LOG 'statement_recovery_failure state=%',SQLSTATE;
      UPDATE public.marketplace_statement_recovery SET attempts=attempts+1,
        next_retry_at=now()+make_interval(secs=>LEAST(3600,5*power(2,LEAST(attempts,9)))::integer),updated_at=now()
        WHERE tenant_id=q.tenant_id AND store_id=q.store_id AND provider=q.provider AND external_order_id=q.external_order_id;
      failed:=failed+1;
    END;
  END LOOP;
  RETURN jsonb_build_object('processed',processed,'failed',failed,'reviewRequired',review_required);
END $$;
REVOKE ALL ON FUNCTION public.recover_marketplace_statement_orders(integer,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.recover_marketplace_statement_orders(integer,uuid,uuid,text,text) TO service_role;
CREATE FUNCTION public.marketplace_statement_detail(
  p_tenant_id uuid,p_store_id uuid,p_statement_id uuid,p_limit integer DEFAULT 25,p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s record; result jsonb;
BEGIN
  IF p_limit IS NULL OR p_offset IS NULL OR p_limit<1 OR p_limit>100 OR p_offset<0 THEN RAISE EXCEPTION 'invalid_pagination'; END IF;
  SELECT * INTO s FROM public.marketplace_settlement_statements
    WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND id=p_statement_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  WITH document_entries AS (
    SELECT e.*,o.id AS matched_order_id,o.order_number,o.financial_reconciliation_status,r.state AS recovery_state,r.attempts AS recovery_attempts,
      EXISTS(SELECT 1 FROM public.marketplace_effective_settlement_entries c WHERE c.id=e.id) AS included_in_totals
    FROM public.marketplace_settlement_entries e LEFT JOIN public.orders o
      ON o.tenant_id=e.tenant_id AND o.store_id=e.store_id AND o.external_provider=e.provider AND o.external_order_id=e.external_order_id
    LEFT JOIN public.marketplace_statement_recovery r ON r.tenant_id=e.tenant_id AND r.store_id=e.store_id
      AND r.provider=e.provider AND r.external_order_id=e.external_order_id
    WHERE e.tenant_id=p_tenant_id AND e.store_id=p_store_id AND e.statement_id=p_statement_id
  ), page AS (
    SELECT id,external_order_id,matched_order_id AS order_id,order_number,component_type,amount_cents,
      entry_revision,document_revision,is_effective,review_status,source,entry_trust_level,
      included_in_totals,financial_reconciliation_status,recovery_state,recovery_attempts,
      (SELECT a.decision FROM public.marketplace_financial_reconciliation_audits a
        WHERE a.tenant_id=p_tenant_id AND a.store_id=p_store_id AND a.provider=s.provider
          AND a.external_order_id=document_entries.external_order_id AND a.statement_ref=s.statement_ref
          AND a.component_name=document_entries.component_type ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS decision
    FROM document_entries ORDER BY external_order_id,component_type,created_at,id LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'statement',jsonb_build_object('id',s.id,'provider',s.provider,'statement_ref',s.statement_ref,
      'document_revision',s.document_revision,'period_start',s.period_start,'period_end',s.period_end,'status',s.status),
    'counts',jsonb_build_object('distinctOrders',(SELECT count(DISTINCT external_order_id) FROM document_entries),
      'documentRows',(SELECT jsonb_array_length(i.frozen_payload->'rows') FROM public.marketplace_statement_import_sessions i
        WHERE i.tenant_id=p_tenant_id AND i.store_id=p_store_id AND i.statement_id=p_statement_id
        ORDER BY i.created_at DESC LIMIT 1),
      'matchedOrders',(SELECT count(DISTINCT external_order_id) FROM document_entries WHERE matched_order_id IS NOT NULL),
      'unmatchedOrders',(SELECT count(DISTINCT external_order_id) FROM document_entries WHERE matched_order_id IS NULL),
      'reviewEntries',(SELECT count(*) FROM document_entries WHERE review_status<>'verified'),
      'effectiveEvents',(SELECT count(*) FROM document_entries WHERE included_in_totals),
      'historicalEntries',(SELECT count(*) FROM document_entries WHERE NOT included_in_totals)),
    'totals',(SELECT coalesce(jsonb_object_agg(component_type,total),'{}'::jsonb) FROM
      (SELECT component_type,sum(amount_cents) AS total FROM document_entries WHERE included_in_totals GROUP BY component_type) t),
    'receipts',jsonb_build_object(
      'demonstratedCents',(SELECT sum(amount_cents) FROM document_entries WHERE included_in_totals AND component_type IN ('demonstrated_payout','refund')),
      'processedCents',(SELECT sum(b.net_transfer_cents) FROM public.marketplace_payout_batches b
        WHERE b.tenant_id=p_tenant_id AND b.store_id=p_store_id AND b.statement_id=p_statement_id
          AND b.provider=s.provider AND b.transfer_status='transferred' AND s.trust_level<>'user_uploaded_validated_layout'),
      'confirmedCents',(SELECT sum(amount_cents) FROM document_entries WHERE included_in_totals AND component_type='confirmed_payout')
    ),
    'entries',(SELECT coalesce(jsonb_agg(page),'[]'::jsonb) FROM page),
    'total',(SELECT count(*) FROM document_entries),'limit',p_limit,'offset',p_offset,
    'bankEvidenceRequired',s.trust_level='user_uploaded_validated_layout'
  ) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.marketplace_statement_detail(uuid,uuid,uuid,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.marketplace_statement_detail(uuid,uuid,uuid,integer,integer) TO service_role;
-- Keep the proven #32 function, changing only comparisons that incorrectly let
-- the legacy source rank defeat an independently higher trust level.
DO $$
DECLARE definition text; old text; replacement text; pair text[];
BEGIN
  SELECT pg_get_functiondef('public.reconcile_external_order_financials(uuid,uuid,text,text,jsonb)'::regprocedure) INTO definition;
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY['ELSIF v_prev_val IS NOT NULL AND v_new_rank < v_prev_rank THEN',
      'ELSIF v_prev_val IS NOT NULL AND v_new_rank < v_prev_rank AND v_new_trust_rank = v_prev_trust_rank THEN'],
    ARRAY['ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 2 AND v_new_rank = 2 THEN',
      'ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 2 AND v_new_rank = 2 AND v_new_trust_rank = v_prev_trust_rank THEN'],
    ARRAY['ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 3 AND v_new_rank = 3 THEN',
      'ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 3 AND v_new_rank = 3 AND v_new_trust_rank = v_prev_trust_rank THEN'],
    ARRAY['ELSIF v_prev_val IS NOT DISTINCT FROM v_new_val AND v_new_rank <= v_prev_rank THEN',
      'ELSIF v_prev_val IS NOT DISTINCT FROM v_new_val AND v_new_rank <= v_prev_rank AND v_new_trust_rank = v_prev_trust_rank THEN']
  ] LOOP
    old:=pair[1]; replacement:=pair[2];
    IF strpos(definition,old)=0 THEN RAISE EXCEPTION 'unexpected_financial_rpc_definition'; END IF;
    definition:=replace(definition,old,replacement);
  END LOOP;
  EXECUTE definition;
END $$;
COMMIT;

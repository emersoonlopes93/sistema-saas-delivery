-- MVP-21A: explicit application RPCs with revoked client EXECUTE in the versioned 60-migration baseline.
-- Scope is limited to signatures with a versioned service-only baseline and confirmed extra client privilege.
-- No Storage, Auth, GraphQL, default ACL or service-role grants are changed.
BEGIN;

-- The checked onboarding RPC is intentionally available to authenticated callers;
-- its unchecked implementation is not a client RPC.
REVOKE EXECUTE ON FUNCTION public.complete_onboarding(jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.complete_onboarding_unchecked(jsonb) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.accept_team_invitation(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accrue_order_loyalty(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.add_cash_movement(uuid, uuid, uuid, uuid, text, integer, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_payment_provider_emergency_block(uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_online_pix_event_with_outbox(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_online_pix_event(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_support_access_grant_atomic(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_99food_financial_run_active(uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_finance_ledger_store_posting_enabled(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_finance_rollout_activation_ready(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.authorize_assisted_catalog_edit_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_99food_financial_self_verification(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_pix_settlement_report_ingestion(uuid, uuid, text, text, text, text, text, text, uuid, timestamp with time zone, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bump_consumer_jar_fence(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_finance_manual_receivable(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_finance_payable(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_print_job(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_combo_max_price(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_create_combo_once(uuid, uuid, uuid, text, text, integer, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_duplicate_product(uuid, uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_fixed_discount_min(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_max_modifier_cost(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_preview_combo(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_products_combo_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_public_price_summaries(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_search_products(uuid, uuid, text, uuid, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_set_sales_mode(uuid, uuid, text, integer, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_99food_financial_sync_run(text, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_catalog_image_cleanup_atomic(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_consumer_refresh_slot(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_online_pix_event_recovery(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_print_jobs(uuid, uuid, uuid, integer, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_release_report_job(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_store_branding_cleanup_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_web_push_deliveries(integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_old_conversion_events(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.close_cash_session(uuid, uuid, uuid, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.combo_group_items_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.combo_storefront_summary(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_catalog_image_cleanup_atomic(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_consumer_refresh_slot(text, text, bigint, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_mercado_pago_oauth_attempt(uuid, text, boolean, text, text, text, text, timestamp with time zone, timestamp with time zone, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_online_pix_refund_with_outbox(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_online_pix_refund(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_print_job(uuid, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.compute_finance_account_balances(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_consumer_auth_deleted(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_finance_opening_and_rollout(uuid, uuid, uuid, timestamp with time zone, text, text, text, jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_online_pix_charge_with_outbox(uuid, uuid, uuid, text, integer, text, timestamp with time zone, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_online_pix_charge(uuid, uuid, uuid, text, integer, text, text, timestamp with time zone, boolean, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_co_purchase_candidates(uuid, uuid, uuid[], uuid[], integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_rules_for_store(uuid, uuid, text, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_store_overview(uuid, uuid, timestamp with time zone, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_combo_draft(uuid, uuid, text, text, integer, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_delivery_area_once(uuid, uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_delivery_quote(uuid, uuid, text, jsonb, double precision, double precision, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_driver_delivery_payout_atomic(uuid, uuid, uuid, text, integer, bigint, uuid, text, date, date, text, uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deactivate_or_delete_consumer_account(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_assisted_catalog_edit_atomic(uuid, uuid, uuid, text, text[], integer, boolean, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.duplicate_combo(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_pix_economic_outbox(jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_print_job(uuid, uuid, uuid, uuid, uuid, text, text, text, text, boolean, uuid, integer, integer, text, integer, text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ensure_default_finance_categories(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.evaluate_delivery_coverage_point(uuid, uuid, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.evaluate_store_operating_state(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_assisted_catalog_edit_handoff_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.exchange_platform_assisted_handoff_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.execute_assisted_catalog_edit_atomic(text, text, text, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_mercado_pago_oauth_attempt(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_mercado_pago_oauth_attempt(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_online_pix_refund(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_print_job(uuid, uuid, uuid, uuid, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_pix_settlement_report(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.find_public_order_replay(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_online_pix_creation(uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_release_report_job_v2(uuid, uuid, text, text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_release_report_job(uuid, uuid, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.generate_saas_invoice_atomic(uuid, uuid, uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, bigint, bigint, bigint, bigint, bigint, bigint, bigint, integer, integer, integer, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, bigint, bigint, bigint, bigint, date, text, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, date, date, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, integer, text, date, date, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_cash_session_metrics(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_dre_analytics(uuid, uuid, timestamp with time zone, timestamp with time zone, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamp with time zone, timestamp with time zone, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_store_pix_reconciliation_summary(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingest_pix_settlement_report_line_leased(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingest_pix_settlement_report_line(uuid, uuid, uuid, text, text, text, text, text, text, integer, integer, integer, integer, integer, timestamp with time zone, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.integration_mappings_combo_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_unit_factor_milli(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_consumer_session_active(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_operational_user_eligible(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_web_push_session_active(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_unrecovered_push_notifications(timestamp with time zone, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lock_combo_rows(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.marketplace_statement_detail(uuid, uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_combo_draft_snapshot(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_combo_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_component_price(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_is_uuid(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_lock_modifier_group_relation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_lock_product_relation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_min_modifier_cost(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_schedule_ok(timestamp with time zone, timestamp with time zone, smallint[], time without time zone, time without time zone, text, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mvp17_store_timezone(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.open_assisted_catalog_edit_session_atomic(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.open_cash_session(uuid, uuid, uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.order_items_combo_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.payment_oauth_attempt(uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prepare_consumer_password_change(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_finance_backfill(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.price_component_modifiers(uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamp with time zone, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_combo(uuid, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_finance_account_statement(uuid, uuid, uuid, date, bigint, boolean, text, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_online_pix_refunds(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_online_pix_settlement_with_outbox(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamp with time zone, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_online_pix_settlement(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamp with time zone, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_order_payment(uuid, uuid, uuid, integer, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_consumer_recovery_authorization(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_consumer_signup_intent(uuid, text, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_online_pix_event_observation(text, text, text, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_order_conversion_attribution(uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_web_push_enqueue_state_atomic(uuid, uuid, uuid, text, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recover_consumer_from_signup_intent(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recover_marketplace_statement_orders(integer, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_online_pix_charge(uuid, uuid, uuid, integer, text, text, text, timestamp with time zone, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_consumer_account_atomic(uuid, text, text, text, boolean, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[], uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.renew_print_job_lease(uuid, uuid, uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.renew_release_report_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_assisted_catalog_edit_atomic(uuid, uuid, uuid, uuid, text, text[], integer, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_combo_sale(uuid, uuid, jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_online_pix_event_identity(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retry_rejected_release_report_job(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_order_loyalty(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_assisted_catalog_edit_atomic(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_assisted_catalog_edit_session_atomic(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_consumer_sessions_atomic(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_platform_assisted_session_by_owner_atomic(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_platform_assisted_session_by_token_atomic(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_combo_draft(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_conversion_rule(uuid, uuid, integer, uuid, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_showcase(uuid, uuid, integer, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_combo_status(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_store_branding_asset_atomic(uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_store_branding_asset_cas(uuid, uuid, uuid, text, text, text, jsonb, boolean, timestamp with time zone, boolean, text, boolean, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_store_operating_status(uuid, uuid, uuid, bigint, text, text, timestamp with time zone, boolean, text, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_finance_manual_receivable(uuid, uuid, uuid, integer, text, timestamp with time zone, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_finance_payable(uuid, uuid, uuid, integer, text, timestamp with time zone, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.showcase_best_sellers(uuid, uuid, timestamp with time zone, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.showcases_for_store(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_mercado_pago_oauth_attempt(uuid, uuid, uuid, text, text, text, text, text, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_platform_assisted_session_atomic(uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_online_pix_refunds(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.test_delivery_coverage(uuid, uuid, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_delivery_order_status(uuid, uuid, uuid, text, text, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_store_branding_atomic(uuid, uuid, uuid, jsonb, timestamp with time zone, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_team_member_access(uuid, uuid, text, uuid, text, uuid[], text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_consumer_address_atomic(uuid, uuid, text, text, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_order_financial_projections_atomic(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_order_payment_allocations_atomic(uuid, uuid, uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_platform_assisted_session_atomic(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_web_push_delivery_context() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_consumer_jar_fence(uuid, bigint, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Internal functions without client EXECUTE in the versioned reference. Service role is untouched.
REVOKE EXECUTE ON FUNCTION public._assert_assisted_catalog_entitlement_locked(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._lock_99food_run_context(uuid, text, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.assert_99food_financial_entitlements(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.assert_99food_financial_runtime_ready(uuid, uuid, integration_connections, timestamp with time zone) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.audit_release_report_job() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_99food_financial_runs_on_deauth() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.catalog_initial_store_availability() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.catalog_single_option_guard() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_finance_bank_account_invariants() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_finance_ledger_entry_insert_lock() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_finance_ledger_tx_immutability() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_finance_rollout_cutoff_immutability() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_storefront_operating_state() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enqueue_replaced_catalog_image() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_catalog_image_path_not_claimed() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.invalidate_99food_financial_auth_on_audit_bind() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.invalidate_99food_financial_auth_on_identity_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.link_99food_bill_entry_on_order() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_marketplace_financial_audit_mutation() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_mkt_fin_immutable_mutation() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_xlsx_reconciliation_materialization() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.provision_store_operating_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.provision_store_order_settings() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.queue_marketplace_statement_recovery() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.resolve_99food_effective_app_shop_id(integration_connections) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_order_operational_notifications() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.validate_store_operating_break() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.verify_finance_ledger_tx_balanced() FROM PUBLIC, anon, authenticated;

-- Client privileges are absent in the versioned baseline for these named relations.
REVOKE ALL ON TABLE public.cash_movements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.cash_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.cashback_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.cashback_transactions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_combo_definitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_combo_group_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_combo_groups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_combo_publications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_image_cleanup FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_labels FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_modifier_groups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_modifier_options FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_product_copies FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_product_groups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_product_labels FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_showcase_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_showcase_stores FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_showcases FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_store_variants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalog_variants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_accounts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_addresses FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_after_sales_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_bff_jars FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_favorites FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_order_reviews FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_refresh_grace FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_revoked_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.consumer_signup_intents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversion_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversion_order_attributions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversion_rule_stores FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversion_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.coupon_redemptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.coupons FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.courier_cash_holdings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.courier_settlement_batches FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.customers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_area_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_area_creation_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_area_modes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_areas FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_quotes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.delivery_zones FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.driver_delivery_payouts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_account_reconciliations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_backfill_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_bank_accounts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_ledger_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_ledger_outbox FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_ledger_rollout_policies FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_ledger_transactions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_manual_receivables FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_opening_balances FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_payable_settlements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_payables FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_receipt_routing_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_receivable_settlements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_reconciliations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.finance_routing_issues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.identity_classifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_connections FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_external_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_product_mappings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_sync_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.loyalty_points_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.loyalty_points_transactions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.loyalty_rewards FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketing_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketing_campaigns FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_effective_settlement_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_authorizations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_bill_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_bill_revisions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_reconciliation_audits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_settlement_confirmation_audits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_settlement_confirmations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_settlement_day_payments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_settlement_revisions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_settlements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_financial_sync_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_payout_batches FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_settlement_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_settlement_statements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_statement_import_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.marketplace_statement_recovery FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.operational_notification_reads FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.operational_notifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_driver_assignments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_financial_projection_revisions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_financial_projections FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_item_modifiers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_payment_allocations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_status_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_charges FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_financial_sync_tasks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_oauth_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_provider_accounts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_provider_event_conflicts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_provider_event_evidence FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_provider_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_refund_operations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_refund_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_release_report_job_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_release_report_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_settlement_reconciliations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_settlement_report_lines FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_settlement_reports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.plan_versions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_assisted_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_commission_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_commission_rule_versions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_commission_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_user_invitations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.print_agents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.print_job_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.print_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.saas_invoice_lines FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.saas_invoices FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.saas_revenue_statements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_branding FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_branding_cleanup FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_breaks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_exception_breaks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_exception_days FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_exception_hours FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_hours FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_operating_status FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_order_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_order_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_printers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.subscription_addons FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.subscription_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_access_grants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_assistance_edit_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_assistance_edit_idempotency FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_assistance_edit_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_assistance_edit_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_ticket_attachments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_ticket_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.support_tickets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.team_invitations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_operational_alert_preferences FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.web_push_deliveries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.web_push_enqueue_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.web_push_subscriptions FROM PUBLIC, anon, authenticated;

DO $revoke_columns$
DECLARE t regclass; col text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.cash_movements'::regclass,
    'public.cash_sessions'::regclass,
    'public.cashback_settings'::regclass,
    'public.cashback_transactions'::regclass,
    'public.catalog_categories'::regclass,
    'public.catalog_combo_definitions'::regclass,
    'public.catalog_combo_group_items'::regclass,
    'public.catalog_combo_groups'::regclass,
    'public.catalog_combo_publications'::regclass,
    'public.catalog_image_cleanup'::regclass,
    'public.catalog_labels'::regclass,
    'public.catalog_modifier_groups'::regclass,
    'public.catalog_modifier_options'::regclass,
    'public.catalog_product_copies'::regclass,
    'public.catalog_product_groups'::regclass,
    'public.catalog_product_labels'::regclass,
    'public.catalog_products'::regclass,
    'public.catalog_showcase_items'::regclass,
    'public.catalog_showcase_stores'::regclass,
    'public.catalog_showcases'::regclass,
    'public.catalog_store_variants'::regclass,
    'public.catalog_variants'::regclass,
    'public.consumer_accounts'::regclass,
    'public.consumer_addresses'::regclass,
    'public.consumer_after_sales_requests'::regclass,
    'public.consumer_bff_jars'::regclass,
    'public.consumer_favorites'::regclass,
    'public.consumer_order_reviews'::regclass,
    'public.consumer_refresh_grace'::regclass,
    'public.consumer_revoked_sessions'::regclass,
    'public.consumer_signup_intents'::regclass,
    'public.conversion_events'::regclass,
    'public.conversion_order_attributions'::regclass,
    'public.conversion_rule_stores'::regclass,
    'public.conversion_rules'::regclass,
    'public.coupon_redemptions'::regclass,
    'public.coupons'::regclass,
    'public.courier_cash_holdings'::regclass,
    'public.courier_settlement_batches'::regclass,
    'public.customers'::regclass,
    'public.delivery_area_audit'::regclass,
    'public.delivery_area_creation_requests'::regclass,
    'public.delivery_area_modes'::regclass,
    'public.delivery_areas'::regclass,
    'public.delivery_quotes'::regclass,
    'public.delivery_zones'::regclass,
    'public.driver_delivery_payouts'::regclass,
    'public.finance_account_reconciliations'::regclass,
    'public.finance_audit_logs'::regclass,
    'public.finance_backfill_runs'::regclass,
    'public.finance_bank_accounts'::regclass,
    'public.finance_categories'::regclass,
    'public.finance_ledger_entries'::regclass,
    'public.finance_ledger_outbox'::regclass,
    'public.finance_ledger_rollout_policies'::regclass,
    'public.finance_ledger_transactions'::regclass,
    'public.finance_manual_receivables'::regclass,
    'public.finance_opening_balances'::regclass,
    'public.finance_payable_settlements'::regclass,
    'public.finance_payables'::regclass,
    'public.finance_receipt_routing_rules'::regclass,
    'public.finance_receivable_settlements'::regclass,
    'public.finance_reconciliations'::regclass,
    'public.finance_routing_issues'::regclass,
    'public.identity_classifications'::regclass,
    'public.integration_audit_logs'::regclass,
    'public.integration_connections'::regclass,
    'public.integration_events'::regclass,
    'public.integration_external_orders'::regclass,
    'public.integration_product_mappings'::regclass,
    'public.integration_sync_jobs'::regclass,
    'public.loyalty_points_settings'::regclass,
    'public.loyalty_points_transactions'::regclass,
    'public.loyalty_rewards'::regclass,
    'public.marketing_audit_logs'::regclass,
    'public.marketing_campaigns'::regclass,
    'public.marketplace_effective_settlement_entries'::regclass,
    'public.marketplace_financial_authorizations'::regclass,
    'public.marketplace_financial_bill_entries'::regclass,
    'public.marketplace_financial_bill_revisions'::regclass,
    'public.marketplace_financial_reconciliation_audits'::regclass,
    'public.marketplace_financial_settlement_confirmation_audits'::regclass,
    'public.marketplace_financial_settlement_confirmations'::regclass,
    'public.marketplace_financial_settlement_day_payments'::regclass,
    'public.marketplace_financial_settlement_revisions'::regclass,
    'public.marketplace_financial_settlements'::regclass,
    'public.marketplace_financial_sync_runs'::regclass,
    'public.marketplace_payout_batches'::regclass,
    'public.marketplace_settlement_entries'::regclass,
    'public.marketplace_settlement_statements'::regclass,
    'public.marketplace_statement_import_sessions'::regclass,
    'public.marketplace_statement_recovery'::regclass,
    'public.operational_notification_reads'::regclass,
    'public.operational_notifications'::regclass,
    'public.order_driver_assignments'::regclass,
    'public.order_financial_projection_revisions'::regclass,
    'public.order_financial_projections'::regclass,
    'public.order_item_modifiers'::regclass,
    'public.order_items'::regclass,
    'public.order_payment_allocations'::regclass,
    'public.order_status_history'::regclass,
    'public.orders'::regclass,
    'public.payment_charges'::regclass,
    'public.payment_events'::regclass,
    'public.payment_financial_sync_tasks'::regclass,
    'public.payment_oauth_attempts'::regclass,
    'public.payment_provider_accounts'::regclass,
    'public.payment_provider_event_conflicts'::regclass,
    'public.payment_provider_event_evidence'::regclass,
    'public.payment_provider_events'::regclass,
    'public.payment_records'::regclass,
    'public.payment_refund_operations'::regclass,
    'public.payment_refund_receipts'::regclass,
    'public.payment_release_report_job_events'::regclass,
    'public.payment_release_report_jobs'::regclass,
    'public.payment_settlement_reconciliations'::regclass,
    'public.payment_settlement_report_lines'::regclass,
    'public.payment_settlement_reports'::regclass,
    'public.plan_versions'::regclass,
    'public.platform_assisted_sessions'::regclass,
    'public.platform_audit_logs'::regclass,
    'public.platform_commission_entries'::regclass,
    'public.platform_commission_rule_versions'::regclass,
    'public.platform_commission_rules'::regclass,
    'public.platform_settings'::regclass,
    'public.platform_user_invitations'::regclass,
    'public.platform_users'::regclass,
    'public.print_agents'::regclass,
    'public.print_job_events'::regclass,
    'public.print_jobs'::regclass,
    'public.saas_invoice_lines'::regclass,
    'public.saas_invoices'::regclass,
    'public.saas_revenue_statements'::regclass,
    'public.store_branding'::regclass,
    'public.store_branding_cleanup'::regclass,
    'public.store_operating_breaks'::regclass,
    'public.store_operating_exception_breaks'::regclass,
    'public.store_operating_exception_days'::regclass,
    'public.store_operating_exception_hours'::regclass,
    'public.store_operating_hours'::regclass,
    'public.store_operating_status'::regclass,
    'public.store_order_counters'::regclass,
    'public.store_order_settings'::regclass,
    'public.store_printers'::regclass,
    'public.subscription_addons'::regclass,
    'public.subscription_events'::regclass,
    'public.support_access_grants'::regclass,
    'public.support_assistance_edit_audit'::regclass,
    'public.support_assistance_edit_idempotency'::regclass,
    'public.support_assistance_edit_requests'::regclass,
    'public.support_assistance_edit_sessions'::regclass,
    'public.support_ticket_attachments'::regclass,
    'public.support_ticket_messages'::regclass,
    'public.support_tickets'::regclass,
    'public.team_invitations'::regclass,
    'public.user_operational_alert_preferences'::regclass,
    'public.web_push_deliveries'::regclass,
    'public.web_push_enqueue_state'::regclass,
    'public.web_push_subscriptions'::regclass
  ] LOOP
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES (%I) ON TABLE %s FROM PUBLIC, anon, authenticated',col,t);
    END LOOP;
  END LOOP;
END
$revoke_columns$;

DO $assert_acl$
DECLARE signature text; fn regprocedure; t regclass; r text;
BEGIN
  IF has_function_privilege('anon','public.complete_onboarding(jsonb)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.complete_onboarding(jsonb)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.complete_onboarding(jsonb)','EXECUTE')
     OR has_function_privilege('anon','public.complete_onboarding_unchecked(jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.complete_onboarding_unchecked(jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'onboarding ACL assertion failed';
  END IF;
  FOREACH signature IN ARRAY ARRAY[
    'public._assert_assisted_catalog_entitlement_locked(uuid)',
    'public._lock_99food_run_context(uuid, text, boolean, boolean)',
    'public.assert_99food_financial_entitlements(uuid, uuid, timestamp with time zone)',
    'public.assert_99food_financial_runtime_ready(uuid, uuid, integration_connections, timestamp with time zone)',
    'public.audit_release_report_job()',
    'public.cancel_99food_financial_runs_on_deauth()',
    'public.catalog_initial_store_availability()',
    'public.catalog_single_option_guard()',
    'public.enforce_finance_bank_account_invariants()',
    'public.enforce_finance_ledger_entry_insert_lock()',
    'public.enforce_finance_ledger_tx_immutability()',
    'public.enforce_finance_rollout_cutoff_immutability()',
    'public.enforce_storefront_operating_state()',
    'public.enqueue_replaced_catalog_image()',
    'public.guard_catalog_image_path_not_claimed()',
    'public.invalidate_99food_financial_auth_on_audit_bind()',
    'public.invalidate_99food_financial_auth_on_identity_change()',
    'public.link_99food_bill_entry_on_order()',
    'public.prevent_marketplace_financial_audit_mutation()',
    'public.prevent_mkt_fin_immutable_mutation()',
    'public.prevent_xlsx_reconciliation_materialization()',
    'public.provision_store_operating_status()',
    'public.provision_store_order_settings()',
    'public.queue_marketplace_statement_recovery()',
    'public.resolve_99food_effective_app_shop_id(integration_connections)',
    'public.sync_order_operational_notifications()',
    'public.validate_store_operating_break()',
    'public.verify_finance_ledger_tx_balanced()'
  ] LOOP
    fn := to_regprocedure(signature);
    IF fn IS NULL OR has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE') THEN
      RAISE EXCEPTION 'internal function ACL assertion failed for %',signature;
    END IF;
  END LOOP;
  FOREACH signature IN ARRAY ARRAY[
    'public.accept_team_invitation(text, uuid, text, text)',
    'public.accrue_order_loyalty(uuid, uuid, uuid, uuid)',
    'public.add_cash_movement(uuid, uuid, uuid, uuid, text, integer, text, uuid)',
    'public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text)',
    'public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text)',
    'public.admin_set_99food_financial_block(uuid, boolean, text, uuid, uuid, text)',
    'public.admin_set_payment_provider_emergency_block(uuid, boolean, text, uuid)',
    'public.apply_online_pix_event_with_outbox(uuid, text, text, jsonb)',
    'public.apply_online_pix_event(uuid, text, text, jsonb)',
    'public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid)',
    'public.approve_support_access_grant_atomic(uuid, uuid, integer)',
    'public.assert_99food_financial_run_active(uuid, text, text, text, text, text, text)',
    'public.assert_finance_ledger_store_posting_enabled(uuid, uuid)',
    'public.assert_finance_rollout_activation_ready(uuid, uuid)',
    'public.assign_order_driver(uuid, uuid, uuid, uuid, uuid, integer, text)',
    'public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text)',
    'public.authorize_assisted_catalog_edit_atomic(text, text, text)',
    'public.begin_99food_financial_self_verification(uuid, uuid, uuid, uuid)',
    'public.begin_pix_settlement_report_ingestion(uuid, uuid, text, text, text, text, text, text, uuid, timestamp with time zone, timestamp with time zone, integer)',
    'public.bump_consumer_jar_fence(uuid, uuid, uuid)',
    'public.cancel_finance_manual_receivable(uuid, uuid, uuid, text, uuid)',
    'public.cancel_finance_payable(uuid, uuid, uuid, text, uuid)',
    'public.cancel_print_job(uuid, uuid, uuid, uuid, text)',
    'public.catalog_combo_max_price(uuid, uuid, jsonb, integer)',
    'public.catalog_create_combo_once(uuid, uuid, uuid, text, text, integer, text, integer)',
    'public.catalog_duplicate_product(uuid, uuid, uuid, uuid, uuid, text, uuid)',
    'public.catalog_fixed_discount_min(uuid, uuid, jsonb)',
    'public.catalog_max_modifier_cost(uuid, uuid, boolean)',
    'public.catalog_preview_combo(uuid, uuid, uuid, integer)',
    'public.catalog_products_combo_guard()',
    'public.catalog_public_price_summaries(uuid, uuid, uuid[])',
    'public.catalog_search_products(uuid, uuid, text, uuid, text, text, integer, integer)',
    'public.catalog_set_sales_mode(uuid, uuid, text, integer, timestamp with time zone, timestamp with time zone)',
    'public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb)',
    'public.claim_99food_financial_sync_run(text, integer, uuid)',
    'public.claim_catalog_image_cleanup_atomic(uuid, uuid, uuid, boolean)',
    'public.claim_consumer_refresh_slot(text, text)',
    'public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text)',
    'public.claim_online_pix_event_recovery(text, integer)',
    'public.claim_print_jobs(uuid, uuid, uuid, integer, integer, text)',
    'public.claim_release_report_job(uuid, uuid, uuid)',
    'public.claim_store_branding_cleanup_batch(integer)',
    'public.claim_web_push_deliveries(integer, integer, integer)',
    'public.cleanup_old_conversion_events(integer, integer)',
    'public.close_cash_session(uuid, uuid, uuid, uuid, integer, text, text)',
    'public.combo_group_items_guard()',
    'public.combo_storefront_summary(uuid, uuid, timestamp with time zone)',
    'public.complete_99food_financial_self_verification(uuid, uuid, uuid, uuid, text, text, text, text, boolean, text, text, jsonb, text, uuid)',
    'public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer)',
    'public.complete_catalog_image_cleanup_atomic(uuid, uuid, uuid, boolean)',
    'public.complete_consumer_refresh_slot(text, text, bigint, uuid, uuid, text, boolean)',
    'public.complete_mercado_pago_oauth_attempt(uuid, text, boolean, text, text, text, text, timestamp with time zone, timestamp with time zone, text[])',
    'public.complete_online_pix_refund_with_outbox(uuid, uuid, text, integer, text)',
    'public.complete_online_pix_refund(uuid, uuid, text, integer, text)',
    'public.complete_print_job(uuid, uuid, uuid, uuid, text, text, text)',
    'public.compute_finance_account_balances(uuid, uuid)',
    'public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text)',
    'public.confirm_consumer_auth_deleted(uuid)',
    'public.confirm_finance_opening_and_rollout(uuid, uuid, uuid, timestamp with time zone, text, text, text, jsonb, boolean, boolean)',
    'public.confirm_online_pix_charge_with_outbox(uuid, uuid, uuid, text, integer, text, timestamp with time zone, boolean)',
    'public.confirm_online_pix_charge(uuid, uuid, uuid, text, integer, text, text, timestamp with time zone, boolean, text, text, boolean)',
    'public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text)',
    'public.conversion_co_purchase_candidates(uuid, uuid, uuid[], uuid[], integer)',
    'public.conversion_rules_for_store(uuid, uuid, text, timestamp with time zone)',
    'public.conversion_store_overview(uuid, uuid, timestamp with time zone, timestamp with time zone, integer)',
    'public.create_combo_draft(uuid, uuid, text, text, integer, text, integer)',
    'public.create_delivery_area_once(uuid, uuid, uuid, uuid, text, jsonb)',
    'public.create_delivery_quote(uuid, uuid, text, jsonb, double precision, double precision, text, text)',
    'public.create_driver_delivery_payout_atomic(uuid, uuid, uuid, text, integer, bigint, uuid, text, date, date, text, uuid, uuid, text, boolean, boolean)',
    'public.create_pos_order(uuid, uuid, uuid, uuid, text, jsonb)',
    'public.create_public_order(uuid, uuid, uuid, text, jsonb)',
    'public.deactivate_or_delete_consumer_account(uuid, boolean)',
    'public.decide_assisted_catalog_edit_atomic(uuid, uuid, uuid, text, text[], integer, boolean, text, text)',
    'public.duplicate_combo(uuid, uuid, text)',
    'public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid)',
    'public.enqueue_pix_economic_outbox(jsonb, integer)',
    'public.enqueue_print_job(uuid, uuid, uuid, uuid, uuid, text, text, text, text, boolean, uuid, integer, integer, text, integer, text, text, text, uuid, jsonb)',
    'public.ensure_default_finance_categories(uuid)',
    'public.evaluate_delivery_coverage_point(uuid, uuid, double precision, double precision)',
    'public.evaluate_store_operating_state(uuid, uuid, timestamp with time zone)',
    'public.exchange_assisted_catalog_edit_handoff_atomic(text, text, text)',
    'public.exchange_platform_assisted_handoff_atomic(text, text, text)',
    'public.execute_assisted_catalog_edit_atomic(text, text, text, text, uuid, jsonb, text)',
    'public.expire_mercado_pago_oauth_attempt(uuid)',
    'public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer, text)',
    'public.fail_mercado_pago_oauth_attempt(uuid, text, text, text)',
    'public.fail_online_pix_refund(uuid, uuid, text, text)',
    'public.fail_print_job(uuid, uuid, uuid, uuid, text, text, text, integer)',
    'public.finalize_pix_settlement_report(uuid, uuid, uuid, text)',
    'public.find_public_order_replay(uuid, uuid, uuid, text, uuid)',
    'public.finish_online_pix_creation(uuid, uuid, text, text, jsonb)',
    'public.finish_release_report_job_v2(uuid, uuid, text, text, text, text, uuid, jsonb)',
    'public.finish_release_report_job(uuid, uuid, text, text, text, text, uuid)',
    'public.generate_saas_invoice_atomic(uuid, uuid, uuid, text, text, timestamp with time zone, timestamp with time zone, jsonb, bigint, bigint, bigint, bigint, bigint, bigint, bigint, integer, integer, integer, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, bigint, bigint, bigint, bigint, date, text, boolean, text, uuid)',
    'public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, date, date, integer, integer)',
    'public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, integer, text, date, date, boolean, text)',
    'public.get_cash_session_metrics(uuid, uuid, uuid)',
    'public.get_dre_analytics(uuid, uuid, timestamp with time zone, timestamp with time zone, date, date)',
    'public.get_profitability_analytics(uuid, uuid, date, date, text, text, text, integer, integer)',
    'public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamp with time zone, timestamp with time zone, text)',
    'public.get_store_pix_reconciliation_summary(uuid, uuid, text)',
    'public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb)',
    'public.ingest_pix_settlement_report_line_leased(uuid, uuid, jsonb)',
    'public.ingest_pix_settlement_report_line(uuid, uuid, uuid, text, text, text, text, text, text, integer, integer, integer, integer, integer, timestamp with time zone, jsonb)',
    'public.integration_mappings_combo_guard()',
    'public.inventory_unit_factor_milli(text)',
    'public.is_consumer_session_active(uuid, uuid)',
    'public.is_operational_user_eligible(uuid)',
    'public.is_web_push_session_active(uuid, uuid)',
    'public.list_unrecovered_push_notifications(timestamp with time zone, integer, integer)',
    'public.lock_combo_rows(uuid, uuid, jsonb)',
    'public.marketplace_statement_detail(uuid, uuid, uuid, integer, integer)',
    'public.mvp17_combo_draft_snapshot(uuid, uuid)',
    'public.mvp17_combo_summary(uuid, uuid)',
    'public.mvp17_component_price(uuid, uuid, uuid)',
    'public.mvp17_is_uuid(text)',
    'public.mvp17_lock_modifier_group_relation()',
    'public.mvp17_lock_product_relation()',
    'public.mvp17_min_modifier_cost(uuid, uuid, boolean)',
    'public.mvp17_schedule_ok(timestamp with time zone, timestamp with time zone, smallint[], time without time zone, time without time zone, text, timestamp with time zone)',
    'public.mvp17_store_timezone(uuid, uuid)',
    'public.open_assisted_catalog_edit_session_atomic(uuid, uuid, text, text)',
    'public.open_cash_session(uuid, uuid, uuid, integer, text, uuid)',
    'public.order_items_combo_guard()',
    'public.payment_oauth_attempt(uuid, uuid, text, text, jsonb)',
    'public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean)',
    'public.prepare_consumer_password_change(uuid, uuid, boolean)',
    'public.preview_finance_backfill(uuid, uuid)',
    'public.price_component_modifiers(uuid, uuid, jsonb, boolean)',
    'public.publish_catalog_product(uuid, uuid, uuid, timestamp with time zone, uuid)',
    'public.publish_combo(uuid, uuid, integer, uuid)',
    'public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text, boolean)',
    'public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb)',
    'public.reconcile_finance_account_statement(uuid, uuid, uuid, date, bigint, boolean, text, uuid, uuid, text, boolean)',
    'public.reconcile_online_pix_refunds(uuid, uuid, jsonb)',
    'public.reconcile_online_pix_settlement_with_outbox(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamp with time zone, jsonb)',
    'public.reconcile_online_pix_settlement(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamp with time zone, jsonb)',
    'public.reconcile_order_payment(uuid, uuid, uuid, integer, text, uuid, uuid, text)',
    'public.record_consumer_recovery_authorization(uuid, uuid, integer)',
    'public.record_consumer_signup_intent(uuid, text, text, text, boolean, boolean, boolean)',
    'public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint)',
    'public.record_online_pix_event_observation(text, text, text, text, text, jsonb, jsonb)',
    'public.record_order_conversion_attribution(uuid, uuid, uuid, text, text, jsonb)',
    'public.record_web_push_enqueue_state_atomic(uuid, uuid, uuid, text, integer, integer, text, integer)',
    'public.recover_consumer_from_signup_intent(uuid, boolean)',
    'public.recover_marketplace_statement_orders(integer, uuid, uuid, text, text)',
    'public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text)',
    'public.refund_online_pix_charge(uuid, uuid, uuid, integer, text, text, text, timestamp with time zone, uuid, boolean, text)',
    'public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid)',
    'public.register_consumer_account_atomic(uuid, text, text, text, boolean, boolean, boolean, boolean)',
    'public.register_web_push_subscription_atomic(uuid, uuid, uuid, text, text, text, text, text, text[], uuid)',
    'public.renew_print_job_lease(uuid, uuid, uuid, uuid, text, integer)',
    'public.renew_release_report_job(uuid, uuid)',
    'public.replace_store_operating_schedule(uuid, uuid, uuid, bigint, jsonb)',
    'public.request_assisted_catalog_edit_atomic(uuid, uuid, uuid, uuid, text, text[], integer, uuid, text)',
    'public.resolve_combo_sale(uuid, uuid, jsonb, timestamp with time zone)',
    'public.resolve_online_pix_event_identity(uuid, text)',
    'public.retry_rejected_release_report_job(uuid, uuid, uuid)',
    'public.reverse_finance_ledger_transaction(uuid, uuid, uuid, text, date, uuid, text, uuid)',
    'public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text)',
    'public.reverse_order_loyalty(uuid, uuid, uuid, uuid, text)',
    'public.revoke_assisted_catalog_edit_atomic(uuid, uuid, uuid, text, text)',
    'public.revoke_assisted_catalog_edit_session_atomic(uuid, text, uuid, text, text)',
    'public.revoke_consumer_sessions_atomic(uuid, uuid, text, text)',
    'public.revoke_platform_assisted_session_by_owner_atomic(uuid, uuid, text, text)',
    'public.revoke_platform_assisted_session_by_token_atomic(text, text)',
    'public.save_combo_draft(uuid, uuid, integer, jsonb)',
    'public.save_conversion_rule(uuid, uuid, integer, uuid, jsonb, uuid[])',
    'public.save_showcase(uuid, uuid, integer, jsonb, uuid[])',
    'public.self_authorize_99food_financial_connection(uuid, uuid, uuid, uuid, text, text, jsonb, text)',
    'public.set_combo_status(uuid, uuid, text)',
    'public.set_store_branding_asset_atomic(uuid, uuid, uuid, text, text, text, jsonb)',
    'public.set_store_branding_asset_cas(uuid, uuid, uuid, text, text, text, jsonb, boolean, timestamp with time zone, boolean, text, boolean, text, boolean)',
    'public.set_store_operating_status(uuid, uuid, uuid, bigint, text, text, timestamp with time zone, boolean, text, timestamp with time zone)',
    'public.settle_courier_cash_batch(uuid, uuid, uuid, text, uuid[], bigint, uuid, date, text, uuid, uuid, text, boolean)',
    'public.settle_finance_manual_receivable(uuid, uuid, uuid, integer, text, timestamp with time zone, text, text, uuid, uuid, text)',
    'public.settle_finance_payable(uuid, uuid, uuid, integer, text, timestamp with time zone, text, text, uuid, uuid, text)',
    'public.showcase_best_sellers(uuid, uuid, timestamp with time zone, integer, integer)',
    'public.showcases_for_store(uuid, uuid, timestamp with time zone)',
    'public.start_mercado_pago_oauth_attempt(uuid, uuid, uuid, text, text, text, text, text, timestamp with time zone)',
    'public.start_platform_assisted_session_atomic(uuid, uuid, uuid, text, text, text)',
    'public.sync_online_pix_refunds(uuid, uuid, uuid, jsonb)',
    'public.test_delivery_coverage(uuid, uuid, double precision, double precision)',
    'public.transition_delivery_order_status(uuid, uuid, uuid, text, text, uuid, boolean, text)',
    'public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text, uuid)',
    'public.transition_order_status(uuid, uuid, uuid, text, text, uuid, text)',
    'public.update_marketplace_settlement_entry_evidence(uuid, uuid, uuid, jsonb, timestamp with time zone)',
    'public.update_store_branding_atomic(uuid, uuid, uuid, jsonb, timestamp with time zone, boolean)',
    'public.update_team_member_access(uuid, uuid, text, uuid, text, uuid[], text)',
    'public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text)',
    'public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text)',
    'public.upsert_consumer_address_atomic(uuid, uuid, text, text, text, text, text, text, text, text, text, boolean)',
    'public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid)',
    'public.upsert_order_financial_projections_atomic(uuid, uuid, text, jsonb)',
    'public.upsert_order_payment_allocations_atomic(uuid, uuid, uuid, uuid, jsonb, boolean)',
    'public.validate_platform_assisted_session_atomic(text, text)',
    'public.validate_web_push_delivery_context()',
    'public.verify_consumer_jar_fence(uuid, bigint, uuid, uuid)'
  ] LOOP
    fn := to_regprocedure(signature);
    IF fn IS NULL OR has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE') OR NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'systemic ACL assertion failed for %', signature;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'public.cash_movements'::regclass,
    'public.cash_sessions'::regclass,
    'public.cashback_settings'::regclass,
    'public.cashback_transactions'::regclass,
    'public.catalog_categories'::regclass,
    'public.catalog_combo_definitions'::regclass,
    'public.catalog_combo_group_items'::regclass,
    'public.catalog_combo_groups'::regclass,
    'public.catalog_combo_publications'::regclass,
    'public.catalog_image_cleanup'::regclass,
    'public.catalog_labels'::regclass,
    'public.catalog_modifier_groups'::regclass,
    'public.catalog_modifier_options'::regclass,
    'public.catalog_product_copies'::regclass,
    'public.catalog_product_groups'::regclass,
    'public.catalog_product_labels'::regclass,
    'public.catalog_products'::regclass,
    'public.catalog_showcase_items'::regclass,
    'public.catalog_showcase_stores'::regclass,
    'public.catalog_showcases'::regclass,
    'public.catalog_store_variants'::regclass,
    'public.catalog_variants'::regclass,
    'public.consumer_accounts'::regclass,
    'public.consumer_addresses'::regclass,
    'public.consumer_after_sales_requests'::regclass,
    'public.consumer_bff_jars'::regclass,
    'public.consumer_favorites'::regclass,
    'public.consumer_order_reviews'::regclass,
    'public.consumer_refresh_grace'::regclass,
    'public.consumer_revoked_sessions'::regclass,
    'public.consumer_signup_intents'::regclass,
    'public.conversion_events'::regclass,
    'public.conversion_order_attributions'::regclass,
    'public.conversion_rule_stores'::regclass,
    'public.conversion_rules'::regclass,
    'public.coupon_redemptions'::regclass,
    'public.coupons'::regclass,
    'public.courier_cash_holdings'::regclass,
    'public.courier_settlement_batches'::regclass,
    'public.customers'::regclass,
    'public.delivery_area_audit'::regclass,
    'public.delivery_area_creation_requests'::regclass,
    'public.delivery_area_modes'::regclass,
    'public.delivery_areas'::regclass,
    'public.delivery_quotes'::regclass,
    'public.delivery_zones'::regclass,
    'public.driver_delivery_payouts'::regclass,
    'public.finance_account_reconciliations'::regclass,
    'public.finance_audit_logs'::regclass,
    'public.finance_backfill_runs'::regclass,
    'public.finance_bank_accounts'::regclass,
    'public.finance_categories'::regclass,
    'public.finance_ledger_entries'::regclass,
    'public.finance_ledger_outbox'::regclass,
    'public.finance_ledger_rollout_policies'::regclass,
    'public.finance_ledger_transactions'::regclass,
    'public.finance_manual_receivables'::regclass,
    'public.finance_opening_balances'::regclass,
    'public.finance_payable_settlements'::regclass,
    'public.finance_payables'::regclass,
    'public.finance_receipt_routing_rules'::regclass,
    'public.finance_receivable_settlements'::regclass,
    'public.finance_reconciliations'::regclass,
    'public.finance_routing_issues'::regclass,
    'public.identity_classifications'::regclass,
    'public.integration_audit_logs'::regclass,
    'public.integration_connections'::regclass,
    'public.integration_events'::regclass,
    'public.integration_external_orders'::regclass,
    'public.integration_product_mappings'::regclass,
    'public.integration_sync_jobs'::regclass,
    'public.loyalty_points_settings'::regclass,
    'public.loyalty_points_transactions'::regclass,
    'public.loyalty_rewards'::regclass,
    'public.marketing_audit_logs'::regclass,
    'public.marketing_campaigns'::regclass,
    'public.marketplace_effective_settlement_entries'::regclass,
    'public.marketplace_financial_authorizations'::regclass,
    'public.marketplace_financial_bill_entries'::regclass,
    'public.marketplace_financial_bill_revisions'::regclass,
    'public.marketplace_financial_reconciliation_audits'::regclass,
    'public.marketplace_financial_settlement_confirmation_audits'::regclass,
    'public.marketplace_financial_settlement_confirmations'::regclass,
    'public.marketplace_financial_settlement_day_payments'::regclass,
    'public.marketplace_financial_settlement_revisions'::regclass,
    'public.marketplace_financial_settlements'::regclass,
    'public.marketplace_financial_sync_runs'::regclass,
    'public.marketplace_payout_batches'::regclass,
    'public.marketplace_settlement_entries'::regclass,
    'public.marketplace_settlement_statements'::regclass,
    'public.marketplace_statement_import_sessions'::regclass,
    'public.marketplace_statement_recovery'::regclass,
    'public.operational_notification_reads'::regclass,
    'public.operational_notifications'::regclass,
    'public.order_driver_assignments'::regclass,
    'public.order_financial_projection_revisions'::regclass,
    'public.order_financial_projections'::regclass,
    'public.order_item_modifiers'::regclass,
    'public.order_items'::regclass,
    'public.order_payment_allocations'::regclass,
    'public.order_status_history'::regclass,
    'public.orders'::regclass,
    'public.payment_charges'::regclass,
    'public.payment_events'::regclass,
    'public.payment_financial_sync_tasks'::regclass,
    'public.payment_oauth_attempts'::regclass,
    'public.payment_provider_accounts'::regclass,
    'public.payment_provider_event_conflicts'::regclass,
    'public.payment_provider_event_evidence'::regclass,
    'public.payment_provider_events'::regclass,
    'public.payment_records'::regclass,
    'public.payment_refund_operations'::regclass,
    'public.payment_refund_receipts'::regclass,
    'public.payment_release_report_job_events'::regclass,
    'public.payment_release_report_jobs'::regclass,
    'public.payment_settlement_reconciliations'::regclass,
    'public.payment_settlement_report_lines'::regclass,
    'public.payment_settlement_reports'::regclass,
    'public.plan_versions'::regclass,
    'public.platform_assisted_sessions'::regclass,
    'public.platform_audit_logs'::regclass,
    'public.platform_commission_entries'::regclass,
    'public.platform_commission_rule_versions'::regclass,
    'public.platform_commission_rules'::regclass,
    'public.platform_settings'::regclass,
    'public.platform_user_invitations'::regclass,
    'public.platform_users'::regclass,
    'public.print_agents'::regclass,
    'public.print_job_events'::regclass,
    'public.print_jobs'::regclass,
    'public.saas_invoice_lines'::regclass,
    'public.saas_invoices'::regclass,
    'public.saas_revenue_statements'::regclass,
    'public.store_branding'::regclass,
    'public.store_branding_cleanup'::regclass,
    'public.store_operating_breaks'::regclass,
    'public.store_operating_exception_breaks'::regclass,
    'public.store_operating_exception_days'::regclass,
    'public.store_operating_exception_hours'::regclass,
    'public.store_operating_hours'::regclass,
    'public.store_operating_status'::regclass,
    'public.store_order_counters'::regclass,
    'public.store_order_settings'::regclass,
    'public.store_printers'::regclass,
    'public.subscription_addons'::regclass,
    'public.subscription_events'::regclass,
    'public.support_access_grants'::regclass,
    'public.support_assistance_edit_audit'::regclass,
    'public.support_assistance_edit_idempotency'::regclass,
    'public.support_assistance_edit_requests'::regclass,
    'public.support_assistance_edit_sessions'::regclass,
    'public.support_ticket_attachments'::regclass,
    'public.support_ticket_messages'::regclass,
    'public.support_tickets'::regclass,
    'public.team_invitations'::regclass,
    'public.user_operational_alert_preferences'::regclass,
    'public.web_push_deliveries'::regclass,
    'public.web_push_enqueue_state'::regclass,
    'public.web_push_subscriptions'::regclass
  ] LOOP
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_table_privilege(r,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR has_any_column_privilege(r,t,'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'systemic relation ACL assertion failed for % role %',t,r;
      END IF;
    END LOOP;
  END LOOP;
END
$assert_acl$;
COMMIT;

# Proposta de contenção de impressão — NÃO EXECUTAR

O diagnóstico comprovou ACL divergente das seis RPCs e quatro tabelas. A execução no DEV exige autorização explícita separada, backup restaurável, conferência de consumidores e janela de observação. O comando abaixo é uma proposta, não foi executado remotamente; não resolve outras divergências sistêmicas e não substitui a promoção coordenada das migrations 61+62. Antes de aplicá-lo, conferir owner, SECURITY DEFINER, search_path e os grants existentes, e determinar se algum consumidor além de PrintingService usa as roles cliente. A API existente usa service_role, mas compatibilidade de todos os consumidores ainda não está comprovada.

```sql
BEGIN;
REVOKE ALL ON FUNCTION public.enqueue_print_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,uuid,integer,integer,text,integer,text,text,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_print_jobs(uuid,uuid,uuid,integer,integer,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.renew_print_job_lease(uuid,uuid,uuid,uuid,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_print_job(uuid,uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_print_job(uuid,uuid,uuid,uuid,text,text,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_print_job(uuid,uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.store_printers, public.print_agents, public.print_jobs, public.print_job_events FROM PUBLIC, anon, authenticated;
DO $$
DECLARE t regclass; col text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.store_printers'::regclass,'public.print_agents'::regclass,'public.print_jobs'::regclass,'public.print_job_events'::regclass] LOOP
    FOR col IN SELECT attname FROM pg_attribute WHERE attrelid=t AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES (%I) ON TABLE %s FROM PUBLIC, anon, authenticated',col,t);
    END LOOP;
  END LOOP;
END $$;
COMMIT;
```

Preserva os grants atuais de service_role; caso estejam ausentes, interromper e investigar, em vez de presumir sucesso. Após a execução autorizada, testar `has_function_privilege`, `has_table_privilege` e `has_column_privilege` para ambas as roles e PUBLIC, direitos de service_role, isolamento e operações da API/Print Agent; RLS, owner, policies, jobs e dados devem permanecer iguais. A migration 62 contém pós-condições adicionais e deve permanecer na promoção coordenada. Reversão de grants inseguros não deve ser automática; eventual restauração seletiva exige revisão de segurança e autorização independente.

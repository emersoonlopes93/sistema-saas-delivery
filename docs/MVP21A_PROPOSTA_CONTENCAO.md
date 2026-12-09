# Proposta de contenção de impressão — NÃO EXECUTAR

O diagnóstico comprovou ACL divergente das seis RPCs e quatro tabelas. A execução no DEV exige autorização explícita separada, backup restaurável, conferência de consumidores e janela de observação. O comando abaixo é uma proposta, não foi executado remotamente; não resolve outras divergências sistêmicas e não substitui a promoção coordenada das migrations 61+62. Antes de aplicá-lo, conferir owner, SECURITY DEFINER, search_path e os grants existentes, e determinar se algum consumidor além de PrintingService usa as roles cliente. A API existente usa service_role, mas compatibilidade de todos os consumidores ainda não está comprovada.

Para os acessos críticos adicionais de aplicação, o SQL explícito e as respectivas pós-condições estão na [migration 63](../supabase/migrations/20261209002151_mvp21a_systemic_acl.sql), SHA-256 LF `a97e505ac53a25d7e8a63a7ae12925d1e77d6f4944659b47b45a31f937a848a2`. Depende dos objetos e roles da referência de 60 migrations, contém assinaturas de diversos módulos e exige ensaios de compatibilidade de consumidores antes da promoção. Preferir avaliar a promoção coordenada 61+62+63 em gate próprio, quando todas as pendências estiverem resolvidas, a executar blocos de contenção independentes sem registro. Nenhuma opção está autorizada ou pronta para execução remota nesta etapa; a 63 não corrige todos os desvios identificados.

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
DO $$
DECLARE f regprocedure; t regclass; r text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.enqueue_print_job(uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,uuid,integer,integer,text,integer,text,text,text,uuid,jsonb)'::regprocedure,
    'public.claim_print_jobs(uuid,uuid,uuid,integer,integer,text)'::regprocedure,
    'public.renew_print_job_lease(uuid,uuid,uuid,uuid,text,integer)'::regprocedure,
    'public.complete_print_job(uuid,uuid,uuid,uuid,text,text,text)'::regprocedure,
    'public.fail_print_job(uuid,uuid,uuid,uuid,text,text,text,integer)'::regprocedure,
    'public.cancel_print_job(uuid,uuid,uuid,uuid,text)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN
      RAISE EXCEPTION 'unsafe function ACL: %', f;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['public.store_printers'::regclass,'public.print_agents'::regclass,'public.print_jobs'::regclass,'public.print_job_events'::regclass] LOOP
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_table_privilege(r,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r,t,'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'unsafe table ACL: % role %', t, r;
      END IF;
    END LOOP;
    IF NOT has_table_privilege('service_role',t,'SELECT') OR NOT has_table_privilege('service_role',t,'INSERT') OR NOT has_table_privilege('service_role',t,'UPDATE') OR NOT has_table_privilege('service_role',t,'DELETE') THEN RAISE EXCEPTION 'service_role table ACL missing: %', t; END IF;
  END LOOP;
END $$;
COMMIT;
```

Preserva os grants atuais de service_role; caso estejam ausentes, interromper e investigar, em vez de presumir sucesso. Após a execução autorizada, testar `has_function_privilege`, `has_table_privilege` e `has_column_privilege` para ambas as roles e PUBLIC, direitos de service_role, isolamento e operações da API/Print Agent; RLS, owner, policies, jobs e dados devem permanecer iguais. A migration 62 contém pós-condições adicionais e deve permanecer na promoção coordenada. Reversão de grants inseguros não deve ser automática; eventual restauração seletiva exige revisão de segurança e autorização independente.

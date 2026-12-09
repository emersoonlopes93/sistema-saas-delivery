'use strict';
// Supabase legacy defaults, documented at
// https://supabase.com/docs/guides/api/securing-your-api#default-privileges
// Applied only BEFORE repository migrations in a disposable reference database.
// Explicit migration REVOKEs still override these defaults. Never apply remotely.
module.exports = `
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
`;

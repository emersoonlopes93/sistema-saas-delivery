# Migration compatibility fixtures

These two immutable test snapshots come from PR #75, commit
`94b24ded294f2027be18c511b8bdfc86c5961a02`, path `supabase/migrations`.
They are applied only to disposable PostgreSQL by the MVP-18B compatibility test.
They are not repository migrations or authorization to promote MVP-21B.

Keeping the snapshots makes CI reproducible after the parallel branch is deleted.
Before a real promotion, compare the effective approved MVP-21B versions again.

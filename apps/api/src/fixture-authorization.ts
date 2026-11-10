const authorizedProject = 'zuysaglsyixtxszmrlex';

export function assertFixtureIntent(env: NodeJS.ProcessEnv): void {
  if (env.CONNECTED_FIXTURE_PROJECT !== authorizedProject || env.CONNECTED_FIXTURE_CONFIRM !== `WRITE_FIXTURES:${authorizedProject}`) {
    throw new Error('Testes conectados exigem comando dedicado e confirmação explícita do projeto DEV autorizado.');
  }
}

export function assertFixtureDestination(env: NodeJS.ProcessEnv): void {
  assertFixtureIntent(env);
  let url: URL;
  try { url = new URL(env.SUPABASE_URL || ''); } catch { throw new Error('Destino Supabase inválido.'); }
  if (url.protocol !== 'https:' || url.hostname !== `${authorizedProject}.supabase.co` || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Destino Supabase não corresponde ao projeto DEV autorizado.');
  }
}

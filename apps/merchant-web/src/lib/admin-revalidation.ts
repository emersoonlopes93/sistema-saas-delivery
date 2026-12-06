/** Auth events are revalidation hints; the API/getUser still verify authorization. */
export function authRevalidationAction(event: string, previousIdentity: string | null, identity?: string) {
  if (event === 'SIGNED_OUT') return 'clear';
  if (!['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)) return 'ignore';
  return !identity || (previousIdentity !== null && previousIdentity !== identity) ? 'clear' : 'revalidate';
}

/** Coalesce signals only while their exact context generation is in flight. */
export function createRevalidationGate() {
  let pending: { key: string; promise: Promise<void> } | undefined;
  return {
    run(key: string, task: () => Promise<void>): Promise<void> {
      if (pending?.key === key) return pending.promise;
      const promise = Promise.resolve().then(task).finally(() => {
        if (pending?.promise === promise) pending = undefined;
      });
      pending = { key, promise };
      return promise;
    },
  };
}

import { requestSignal } from "./runtime.ts";

/** Revokes only the captured session. Never consults or changes the live SDK/storage. */
export async function revokePreviousSession(
  accessToken: string | undefined,
  options: {
    supabaseUrl: string;
    publicKey: string;
    online: boolean;
    request?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<"revoked" | "pending" | "offline" | "absent"> {
  if (!accessToken) return "absent";
  if (!options.online) return "offline";
  const deadline = requestSignal([], options.timeoutMs ?? 5000);
  try {
    const origin = new URL(options.supabaseUrl);
    if (origin.protocol !== "https:" || origin.username || origin.password)
      return "pending";
    const response = await (options.request ?? fetch)(
      `${origin.origin}/auth/v1/logout?scope=local`,
      {
        method: "POST",
        signal: deadline.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: {
          apikey: options.publicKey,
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return response.ok ? "revoked" : "pending";
  } catch {
    // No credential journal/retry: offline/network failure cannot delay local erasure.
    return "pending";
  } finally {
    accessToken = undefined;
    deadline.dispose();
  }
}

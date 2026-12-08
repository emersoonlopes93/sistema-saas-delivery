import { Capacitor, registerPlugin } from "@capacitor/core";

export const Native = registerPlugin<{
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  clear(): Promise<void>;
  configureAlerts(options: {
    contextKey: string;
    enabled: boolean;
    revision: number;
  }): Promise<void>;
  claimEvent(options: {
    contextKey: string;
    eventId: string;
  }): Promise<{ claimed: boolean }>;
  theme(options: { dark: boolean }): Promise<void>;
  pushEnable(): Promise<{ token: string }>;
  pushRefresh(): Promise<{ token: string }>;
  pushDisable(): Promise<void>;
  bind(options: {
    installationId: string;
    generation: number;
    enabled: boolean;
    revision: number;
  }): Promise<void>;
  addListener(
    event: "pushEvent",
    callback: (event: {
      eventId: string;
      generation: string;
      installationId: string;
      tapped?: boolean;
    }) => void,
  ): Promise<{ remove(): Promise<void> }>;
  addListener(
    event: "pushTokenRotated",
    callback: () => void,
  ): Promise<{ remove(): Promise<void> }>;
}>("PedeHubSecure");

const volatile = new Map<string, string>();
let sessionWritesAllowed = true;
export function permitSessionWrites(allowed: boolean) {
  sessionWritesAllowed = allowed;
}
export function sessionWritesPermitted() {
  return sessionWritesAllowed;
}
export const browserTest =
  import.meta.env.VITE_MOBILE_BROWSER_TEST === "true" &&
  !Capacitor.isNativePlatform();
export const secureStorage = {
  async getItem(key: string) {
    return browserTest
      ? (volatile.get(key) ?? null)
      : (await Native.get({ key })).value;
  },
  async setItem(key: string, value: string) {
    if (!sessionWritesAllowed && key.startsWith("pedehub-mobile-auth")) return;
    if (browserTest) volatile.set(key, value);
    else await Native.set({ key, value });
  },
  async removeItem(key: string) {
    if (browserTest) volatile.delete(key);
    else await Native.remove({ key });
  },
};

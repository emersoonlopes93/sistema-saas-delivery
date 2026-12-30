import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";
const config: CapacitorConfig = {
  appId: "com.pedehub.gestor",
  appName: "PedeHub Gestor",
  webDir: "dist",
  server: { hostname: "localhost", androidScheme: "https", cleartext: false, errorPath: 'webview-required.html' },
  android: { allowMixedContent: false, webContentsDebuggingEnabled: false, minWebViewVersion: 109, backgroundColor: "#111827" },
  cordova: { accessOrigins: ['https://localhost', 'https://api.pedehub.com', 'https://supabase.pedehub.com', 'https://api2.pedehub.com', 'https://supabase-dev.pedehub.com', 'https://api2.kigula.dpdns.org', 'https://supabase-dev.kigula.dpdns.org'] },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 0,
      launchFadeOutDuration: 0,
      backgroundColor: "#111827",
      androidSplashResourceName: "launch_background",
      showSpinner: false,
    },
    Keyboard: { resize: KeyboardResize.Body },
  },
};
export default config;

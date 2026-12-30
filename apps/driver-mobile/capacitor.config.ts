import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.pedehub.entregador',
  appName: 'PedeHub Entregador',
  webDir: 'dist',
  server: { hostname: 'localhost', androidScheme: 'https', cleartext: false },
  android: { allowMixedContent: false, webContentsDebuggingEnabled: false, minWebViewVersion: 109, backgroundColor: '#111827' },
  cordova: {
    accessOrigins: [
      'https://localhost',
      'https://api2.kigula.dpdns.org',
      'https://supabase-dev.kigula.dpdns.org',
    ],
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 0,
      launchFadeOutDuration: 0,
      backgroundColor: '#111827',
      androidSplashResourceName: 'launch_background',
      showSpinner: false,
    },
    Keyboard: { resize: 'body' },
  },
};

export default config;

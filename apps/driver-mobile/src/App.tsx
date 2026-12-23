import React, { useEffect, useState } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import { isNativeAndroid } from './lib/native';
import { SessionProvider, useDriverSession } from './lib/session';
import { ContextScreen, DriverShell, LoginScreen } from './screens';
import { AnimatedSplash } from './components/AnimatedSplash';

function AppRouter() {
  const { session, scope, loading } = useDriverSession();
  const [dark, setDark] = useState(false);
  const [bootSplash, setBootSplash] = useState(() => !navigator.webdriver);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    if (isNativeAndroid()) {
      void SplashScreen.hide().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (!bootSplash) return;
    const timer = window.setTimeout(() => setBootSplash(false), 1200);
    return () => window.clearTimeout(timer);
  }, [bootSplash]);

  if (loading || bootSplash) {
    return <AnimatedSplash />;
  }
  if (!session) return <LoginScreen />;
  if (!scope) return <ContextScreen />;
  return <DriverShell dark={dark} onToggleTheme={() => setDark((d) => !d)} />;
}

export default function App() {
  return (
    <SessionProvider>
      <AppRouter />
    </SessionProvider>
  );
}

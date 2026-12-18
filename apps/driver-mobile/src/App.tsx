import React, { useEffect, useState } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import { isNativeAndroid } from './lib/native';
import { SessionProvider, useDriverSession } from './lib/session';
import { ContextScreen, DriverShell, LoginScreen } from './screens';

function AppRouter() {
  const { session, scope, loading } = useDriverSession();
  const [dark, setDark] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    if (!loading && isNativeAndroid()) {
      void SplashScreen.hide().catch(() => undefined);
    }
  }, [loading]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[var(--muted)]">
        Carregando...
      </div>
    );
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

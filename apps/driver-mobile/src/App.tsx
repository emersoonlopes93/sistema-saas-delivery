import React, { useEffect, useState } from 'react';
import { SessionProvider, useDriverSession } from './lib/session';
import { ContextScreen, DriverShell, LoginScreen } from './screens';
import { AnimatedSplash } from './components/AnimatedSplash';

function AppRouter() {
  const { session, scope, loading } = useDriverSession();
  const [dark, setDark] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  if (loading) {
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

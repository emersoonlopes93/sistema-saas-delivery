import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const res = 'android/app/src/main/res';

test('Android launch is neutral, keeping the installed app icon unchanged', () => {
  const theme = read(`${res}/values/styles.xml`);
  assert.match(theme, /name="windowSplashScreenBackground">@color\/launch_background</);
  assert.match(theme, /name="windowSplashScreenAnimatedIcon">@drawable\/launch_splash_empty</);
  assert.match(theme, /name="postSplashScreenTheme">@style\/AppTheme\.NoActionBar</);
  assert.match(theme, /name="android:windowBackground">@drawable\/launch_background</);
  assert.match(read(`${res}/drawable/launch_splash_empty.xml`), /android:color="@android:color\/transparent"/);
  assert.match(read(`${res}/drawable/launch_background.xml`), /android:color="@color\/launch_background"/);
  assert.match(read(`${res}/values/launch_colors.xml`), /name="launch_background">#111827</);
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);
});

test('Native and web first frames share the same background without a held native splash', () => {
  const config = read('capacitor.config.ts');
  assert.match(config, /android: \{[^}]*backgroundColor: ['"]#111827['"]/);
  assert.match(config, /launchAutoHide: true/);
  assert.match(config, /launchShowDuration: 0/);
  assert.match(config, /launchFadeOutDuration: 0/);
  assert.match(config, /androidSplashResourceName: ['"]launch_background['"]/);
  const html = read('index.html');
  assert.match(html, /#root:empty,[\s\S]*#root:has\(\.splash-screen\)\s*\{\s*background: #111827;/);
  assert.match(read('src/index.css'), /\.splash-screen\s*\{[\s\S]*?#111827/);
});

test('Entregador displays its only branded animation while the session actually loads', () => {
  const app = read('src/App.tsx');
  assert.match(app, /if \(loading\) \{\s*return <AnimatedSplash \/>;/);
  assert.doesNotMatch(app, /bootSplash|SplashScreen\.hide|setTimeout|navigator\.webdriver/);
});

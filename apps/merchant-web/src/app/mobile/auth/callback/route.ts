import { createHash } from 'node:crypto';

// A verified Android App Link is handled by the app. This isolated fallback
// does not consume, transmit, or render the query string.
const script = "history.replaceState(null,'','/mobile/auth/callback');";
const scriptHash = createHash('sha256').update(script).digest('base64');
const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Recuperação PedeHub</title></head><body><h1>Continue no PedeHub Gestor</h1><p>Se o aplicativo não abriu, confira se ele está instalado e se a abertura de links compatíveis está permitida. Depois, solicite um novo link no aplicativo.</p><script>${script}</script></body></html>`;

export function GET() {
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store, max-age=0',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'`,
    },
  });
}

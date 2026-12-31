/** Only an explicitly approved HTTPS style can be bundled or requested. */
export function resolveApprovedMapStyle(env: Record<string, string | undefined>) {
  const providerApproved = env.VITE_DELIVERY_MAP_PROVIDER_APPROVED === "true";
  const value = env.VITE_DELIVERY_MAP_STYLE_URL?.trim() || "";
  if (providerApproved) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password) {
        return { providerApproved, styleUrl: value, origin: url.origin };
      }
    } catch {
      // Invalid or absent configuration: preserve the operational fallback.
    }
  }
  return { providerApproved, styleUrl: null, origin: null };
}

/** Extend only the two fetch directives of the existing mobile HTML CSP. */
export function extendMapCsp(html: string, origin: string | null): string {
  if (!origin) return html;
  return html.replace(/(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/i,
    (_, before: string, policy: string, after: string) => {
      const directives = policy.split(";").map(value => value.trim()).filter(Boolean);
      for (const name of ["connect-src", "img-src"]) {
        const index = directives.findIndex(value => value.startsWith(name + " "));
        if (index >= 0 && !directives[index].split(/\s+/).includes(origin)) {
          directives[index] += " " + origin;
        }
      }
      if (!directives.some(value => value.startsWith("worker-src "))) {
        directives.push("worker-src 'self' blob:");
      }
      return before + directives.join("; ") + after;
    });
}

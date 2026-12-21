/**
 * Official PedeHub Gestor Brand Components
 * Uses the exact official vector geometry from
 * apps/merchant-mobile/android/app/src/main/res/drawable/ic_pedehub_launcher.xml
 */

export function PedeHubMark({
  size = 36,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 108 108"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`ds-brand-mark ${className}`.trim()}
    >
      <rect width="108" height="108" rx="24" fill="#16815E" />
      <path
        fill="#FFFFFF"
        d="M33,27h23a19,19 0,0 1,0 38H46v18H33zM46,40v12h10a6,6 0,0 0,0 -12z"
      />
    </svg>
  );
}

export function PedeHubLogo({
  size = "md",
  showEnvBadge = false,
  className = "",
}: {
  size?: "sm" | "md" | "lg";
  showEnvBadge?: boolean;
  className?: string;
}) {
  const env = (import.meta.env.VITE_APP_ENV || "dev").trim().toLowerCase();
  const isProd = env === "production" || env === "prod";
  const markSize = size === "sm" ? 30 : size === "lg" ? 48 : 34;

  return (
    <span className={`ds-logo ds-logo-${size} ${className}`.trim()}>
      <PedeHubMark size={markSize} />
      <span className="ds-logo-text">
        <span className="ds-logo-name">PedeHub</span>
        <span className="ds-logo-sub">Gestor</span>
      </span>
      {showEnvBadge && !isProd && (
        <span className="ds-env-pill" aria-label={`Ambiente ${env.toUpperCase()}`}>
          {env.toUpperCase()}
        </span>
      )}
    </span>
  );
}

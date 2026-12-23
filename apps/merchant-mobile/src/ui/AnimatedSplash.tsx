import { PedeHubMark } from "./brand";

export function AnimatedSplash({ error }: { error?: string }) {
  return (
    <div
      className="splash-screen"
      role="status"
      aria-live="polite"
      aria-label={error || "Carregando PedeHub Gestor"}
    >
      <div className="splash-center">
        <div className="splash-badge-wrap">
          <span className="splash-ring splash-ring-outer" aria-hidden="true" />
          <span className="splash-ring splash-ring-inner" aria-hidden="true" />
          <div className="splash-badge">
            <PedeHubMark size={64} />
          </div>
        </div>

        <div className="splash-copy">
          <h1 className="splash-title">PedeHub Gestor</h1>
          <p className="splash-subtitle">Painel do Lojista</p>
        </div>

        {error ? (
          <p className="splash-error" role="alert">
            {error}
          </p>
        ) : (
          <div className="splash-loader" aria-hidden="true">
            <div className="splash-progress-track">
              <div className="splash-progress-bar" />
            </div>
            <div className="splash-dots">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

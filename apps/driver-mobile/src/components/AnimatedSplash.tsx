export function AnimatedSplash() {
  return (
    <div
      className="splash-screen"
      role="status"
      aria-live="polite"
      aria-label="Carregando PedeHub Entregador"
    >
      <div className="splash-center">
        <div className="splash-badge-wrap">
          <span className="splash-ring splash-ring-outer" aria-hidden="true" />
          <span className="splash-ring splash-ring-inner" aria-hidden="true" />
          <div className="splash-badge" aria-hidden="true">
            <svg viewBox="0 0 108 108" width="52" height="52">
              <path
                fill="#FFFFFF"
                d="M33,27h23a19,19 0,0 1,0 38H46v18H33zM46,40v12h10a6,6 0,0 0,0 -12z"
              />
            </svg>
          </div>
        </div>

        <div className="splash-copy">
          <h1 className="splash-title">PedeHub Entregador</h1>
          <p className="splash-subtitle">App do Entregador</p>
        </div>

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
      </div>
    </div>
  );
}

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Message, useOnline } from "../ui/kit";

export function SettingsHeader({
  title,
  subtitle,
  backTo = "/settings",
}: {
  title: string;
  subtitle?: string;
  backTo?: string;
}) {
  return (
    <header className="settings-header">
      <Link to={backTo} className="settings-back" aria-label="Voltar">
        <ArrowLeft size={20} />
      </Link>
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
    </header>
  );
}

export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <Message error>
      Você está offline. Visualização disponível; alterações exigem conexão.
    </Message>
  );
}

export function NoPermission({
  title,
  message = "Seu perfil não tem permissão para acessar esta configuração.",
}: {
  title: string;
  message?: string;
}) {
  return (
    <div className="settings-page">
      <SettingsHeader title={title} />
      <Message error>{message}</Message>
    </div>
  );
}

export function StaleDraftBanner({
  visible,
  onReload,
}: {
  visible: boolean;
  onReload: () => void;
}) {
  if (!visible) return null;
  return (
    <Message>
      <div>
        <strong>Atualização detectada em segundo plano.</strong> Suas edições locais foram preservadas.{" "}
        <button type="button" className="ghost-btn" onClick={onReload}>
          Recarregar do servidor
        </button>
      </div>
    </Message>
  );
}

export function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="section-card">
      <div>
        <strong>{title}</strong>
        {hint && <p style={{ margin: "0.2rem 0 0", color: "var(--muted)", fontSize: "0.85rem" }}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Message, OfflineState, PageHeader, useOnline } from "../ui/kit";

export function SettingsHeader({
  title,
  subtitle,
  backTo = "/settings",
}: {
  title: string;
  subtitle?: string;
  backTo?: string;
}) {
  const navigate = useNavigate();
  return (
    <PageHeader
      title={title}
      subtitle={subtitle}
      onBack={() => navigate(backTo)}
      backLabel="Voltar"
    />
  );
}

export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <OfflineState message="Você está offline. Visualização disponível; alterações exigem conexão." />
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
        <strong>Atualização detectada em segundo plano.</strong> Suas edições
        locais foram preservadas.{" "}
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
        {hint && (
          <p style={{ margin: "3px 0 0", color: "var(--muted)", fontSize: 13 }}>
            {hint}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}

export type PushDiagnosticStatus =
  | "active"
  | "prompt"
  | "denied"
  | "blocked"
  | "pending"
  | "temporary_error"
  | "unavailable";

export interface PushDiagnostic {
  status: PushDiagnosticStatus;
  title: string;
  description: string;
  canRequestPermission: boolean;
  canOpenSettings: boolean;
  canRetry: boolean;
  serverRegistered: boolean;
  consent: boolean;
}

export interface PushRegistrationState {
  consent: boolean;
  bindState: "pending" | "bound";
}

/**
 * Executa a transição segura de vínculo nativo preservando consentimento já autorizado:
 * - Antes de Native.bind: mantém `consent: true` com `bindState: "pending"` para recuperação automática.
 * - Se Native.bind falhar: mantém `consent: true` e `bindState: "pending"` (reconcilePush retenta).
 * - Se o epoch/contexto rotacionar durante o bind: NÃO marca como "bound" e sinaliza revogação.
 * - Somente após bind + epoch íntegro confirma `bindState: "bound"`.
 */
export async function executeBindingWithConsentPreserved(params: {
  capturedEpoch: number;
  currentEpoch: () => number;
  expectedInstallationId?: string;
  expectedGeneration?: number;
  saveState: (state: PushRegistrationState) => Promise<void>;
  nativeBind: () => Promise<{ bound?: boolean; installationId?: string; generation?: number } | void>;
  verifyNativeBound?: () => Promise<{
    bound?: boolean;
    boundInstallationId?: string;
    boundGeneration?: number;
  }>;
  onStaleBind: () => Promise<void>;
}): Promise<"bound" | "pending" | "stale"> {
  await params.saveState({ consent: true, bindState: "pending" });
  if (params.capturedEpoch !== params.currentEpoch()) {
    await params.onStaleBind();
    return "stale";
  }
  const bindResult = await params.nativeBind();
  if (params.capturedEpoch !== params.currentEpoch()) {
    await params.onStaleBind();
    return "stale";
  }
  // Never treat a silent resolve (e.g. stale_revision returning bound:false) as confirmed binding.
  if (bindResult && bindResult.bound === false) {
    return "pending";
  }
  if (params.verifyNativeBound) {
    const status = await params.verifyNativeBound();
    if (params.capturedEpoch !== params.currentEpoch()) {
      await params.onStaleBind();
      return "stale";
    }
    const idOk =
      !params.expectedInstallationId ||
      status.boundInstallationId === params.expectedInstallationId;
    const genOk =
      params.expectedGeneration === undefined ||
      Number(status.boundGeneration) === params.expectedGeneration;
    if (!status.bound || !idOk || !genOk) {
      return "pending";
    }
  }
  await params.saveState({ consent: true, bindState: "bound" });
  return "bound";
}

export function shouldReconcileRegistration(state: PushRegistrationState): boolean {
  return state.consent === true;
}

export interface PushDiagnosticInput {
  isNative: boolean;
  fcmAvailable: boolean;
  supported: boolean;
  permission: "granted" | "prompt" | "denied" | "blocked" | "unsupported";
  osEnabled: boolean;
  online: boolean;
  configEnabled: boolean;
  workerEnabled: boolean;
  consent: boolean;
  installationId: string;
  expectedGeneration: number;
  serverActiveGeneration: number | null;
  nativeBound: boolean;
  nativeBoundInstallationId: string;
  nativeBoundGeneration: number;
  alertEnabled: boolean;
  alertContextKey: string;
  expectedContextKey: string;
}

export function evaluatePushDiagnostic(input: PushDiagnosticInput): PushDiagnostic {
  if (!input.isNative) {
    return {
      status: "unavailable",
      title: "Indisponível no navegador",
      description:
        "Alertas em segundo plano funcionam no aplicativo Android instalado. No navegador, mantenha esta tela aberta.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: false,
      serverRegistered: false,
      consent: false,
    };
  }
  if (!input.fcmAvailable || !input.supported) {
    return {
      status: "unavailable",
      title: "Funcionalidade indisponível",
      description:
        "Esta versão do aplicativo ainda não possui suporte completo a notificações em segundo plano.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: false,
      serverRegistered: false,
      consent: false,
    };
  }
  if (input.permission === "blocked") {
    return {
      status: "blocked",
      title: "Permissão bloqueada pelo Android",
      description:
        "Ative as notificações nas configurações do aparelho para receber pedidos com a tela bloqueada.",
      canRequestPermission: false,
      canOpenSettings: true,
      canRetry: false,
      serverRegistered: false,
      consent: input.consent,
    };
  }
  if (input.permission === "denied") {
    return {
      status: "denied",
      title: "Permissão negada",
      description:
        "Sem permissão do Android, novos pedidos só avisam quando o aplicativo está aberto.",
      canRequestPermission: true,
      canOpenSettings: true,
      canRetry: false,
      serverRegistered: false,
      consent: input.consent,
    };
  }
  if (input.permission === "prompt") {
    return {
      status: "prompt",
      title: "Permissão ainda não concedida",
      description:
        "Permita notificações para ser avisado de novos pedidos mesmo com o app minimizado ou a tela bloqueada.",
      canRequestPermission: true,
      canOpenSettings: false,
      canRetry: false,
      serverRegistered: false,
      consent: input.consent,
    };
  }
  if (!input.online) {
    return {
      status: "temporary_error",
      title: "Sem conexão para confirmar o registro",
      description:
        "A permissão do Android está ativa, mas não foi possível confirmar o vínculo agora. Verifique sua internet.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: true,
      serverRegistered: false,
      consent: input.consent,
    };
  }
  if (!input.configEnabled || !input.workerEnabled) {
    return {
      status: "unavailable",
      title: "Funcionalidade indisponível",
      description:
        "As notificações em segundo plano estão temporariamente desativadas neste ambiente.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: false,
      serverRegistered: false,
      consent: input.consent,
    };
  }

  const serverMatches =
    input.serverActiveGeneration !== null &&
    input.serverActiveGeneration > 0 &&
    input.serverActiveGeneration === input.expectedGeneration;
  const nativeMatches =
    input.nativeBound &&
    input.nativeBoundInstallationId === input.installationId &&
    input.nativeBoundGeneration === input.expectedGeneration &&
    input.alertEnabled &&
    input.alertContextKey === input.expectedContextKey;

  if (input.consent && input.osEnabled && serverMatches && nativeMatches) {
    return {
      status: "active",
      title: "Notificações ativas",
      description:
        "Este aparelho está pronto para receber alertas mesmo com o aplicativo minimizado ou a tela bloqueada.",
      canRequestPermission: false,
      canOpenSettings: true,
      canRetry: false,
      serverRegistered: true,
      consent: true,
    };
  }

  if (input.consent && serverMatches && !nativeMatches) {
    return {
      status: "pending",
      title: "Registro pendente",
      description:
        "O aparelho está cadastrado na loja, mas o vínculo local precisa ser renovado neste celular.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: true,
      serverRegistered: true,
      consent: true,
    };
  }

  if (input.consent && !serverMatches) {
    return {
      status: "pending",
      title: "Registro pendente",
      description:
        "A permissão foi concedida, mas o vínculo deste aparelho com a loja ainda precisa ser concluído.",
      canRequestPermission: false,
      canOpenSettings: false,
      canRetry: true,
      serverRegistered: false,
      consent: true,
    };
  }

  return {
    status: "pending",
    title: "Registro pendente",
    description:
      "Finalize a ativação para vincular este aparelho aos alertas desta unidade.",
    canRequestPermission: true,
    canOpenSettings: false,
    canRetry: true,
    serverRegistered: serverMatches,
    consent: input.consent,
  };
}

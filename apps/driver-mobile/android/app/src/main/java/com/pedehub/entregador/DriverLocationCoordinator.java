package com.pedehub.entregador;

/**
 * Máquina de estado pura (testável em JVM) para coleta autorizada de localização.
 * - Não enfileira pontos offline quando a rede cai.
 * - Respeita intervalo mínimo de envio (>= 10s).
 * - Encerra imediatamente em 401/403/409 (stopCollection) ou troca/fim de sessão.
 */
final class DriverLocationCoordinator {
    static final class Context {
        final String apiUrl;
        final String accessToken;
        final String tenantId;
        final String storeId;
        final String sessionId;
        final long generation;
        final String orderId;
        final int assignmentVersion;
        final int intervalSeconds;

        Context(
                String apiUrl,
                String accessToken,
                String tenantId,
                String storeId,
                String sessionId,
                long generation,
                String orderId,
                int assignmentVersion,
                int intervalSeconds) {
            this.apiUrl = apiUrl;
            this.accessToken = accessToken;
            this.tenantId = tenantId;
            this.storeId = storeId;
            this.sessionId = sessionId;
            this.generation = generation;
            this.orderId = orderId;
            this.assignmentVersion = assignmentVersion;
            this.intervalSeconds = Math.max(10, Math.min(120, intervalSeconds));
        }

        boolean hasOrder() {
            return orderId != null && !orderId.trim().isEmpty();
        }

        boolean isValid() {
            boolean orderPairValid = hasOrder() ? assignmentVersion > 0 : assignmentVersion == 0;
            return apiUrl != null && apiUrl.startsWith("https://")
                    && accessToken != null && !accessToken.isEmpty()
                    && tenantId != null && !tenantId.isEmpty()
                    && storeId != null && !storeId.isEmpty()
                    && sessionId != null && !sessionId.isEmpty()
                    && generation > 0
                    && orderPairValid;
        }
    }

    enum DispatchDecision {
        SEND,
        SKIP_NOT_RUNNING,
        SKIP_THROTTLED,
        SKIP_INVALID_COORDS
    }

    private Context activeContext = null;
    private long lastSentAtMs = 0L;
    private long lastCapturedAtMs = 0L;

    synchronized boolean start(Context ctx) {
        if (ctx == null || !ctx.isValid()) return false;
        this.activeContext = ctx;
        this.lastSentAtMs = 0L;
        this.lastCapturedAtMs = 0L;
        return true;
    }

    synchronized void stop() {
        this.activeContext = null;
        this.lastSentAtMs = 0L;
        this.lastCapturedAtMs = 0L;
    }

    synchronized boolean isRunning() {
        return activeContext != null && activeContext.isValid();
    }

    synchronized Context getActiveContext() {
        return activeContext;
    }

    synchronized DispatchDecision evaluateSample(
            double latitude,
            double longitude,
            float accuracyM,
            long capturedAtMs,
            long nowMs) {
        if (!isRunning()) return DispatchDecision.SKIP_NOT_RUNNING;
        if (Double.isNaN(latitude) || Double.isNaN(longitude)
                || latitude < -90.0 || latitude > 90.0
                || longitude < -180.0 || longitude > 180.0
                || Float.isNaN(accuracyM) || accuracyM < 0f || accuracyM > 500f) {
            return DispatchDecision.SKIP_INVALID_COORDS;
        }
        if (capturedAtMs <= lastCapturedAtMs) {
            return DispatchDecision.SKIP_THROTTLED;
        }
        long minIntervalMs = activeContext.intervalSeconds * 1000L;
        if (lastSentAtMs > 0 && (nowMs - lastSentAtMs) < minIntervalMs) {
            return DispatchDecision.SKIP_THROTTLED;
        }
        return DispatchDecision.SEND;
    }

    synchronized void markSent(long capturedAtMs, long nowMs) {
        this.lastCapturedAtMs = capturedAtMs;
        this.lastSentAtMs = nowMs;
    }

    /**
     * Avalia resposta HTTP do servidor. Retorna true se a coleta deve ser encerrada imediatamente.
     * Erros transitórios (429, 5xx, IO) NÃO param nem enfileiram; apenas aguardam próximo ciclo.
     */
    synchronized boolean handleHttpResponse(int statusCode, boolean stopCollectionFlag) {
        if (statusCode == 401 || statusCode == 403 || statusCode == 409 || stopCollectionFlag) {
            stop();
            return true;
        }
        return false;
    }
}

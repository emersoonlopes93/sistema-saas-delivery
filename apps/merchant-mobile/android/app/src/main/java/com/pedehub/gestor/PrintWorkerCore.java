package com.pedehub.gestor;

import java.io.IOException;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Pure operational protocol engine for Android Bluetooth printing.
 * R03: Strict authorize-dispatch response validation + monotonic lease deadline checks at byte boundary.
 */
final class PrintWorkerCore {
    private static final long LEASE_DURATION_MS = 60_000L;
    private static final long CONSERVATIVE_LEASE_MARGIN_MS = 10_000L;

    interface ApiClient {
        JSONObject claimOne(String destination) throws ApiException;
        JSONObject authorizeDispatch(String jobId, String leaseToken, int attemptNumber, String printerId, String payloadSha256) throws ApiException;
        JSONObject renewLease(String jobId, String leaseToken, int leaseSeconds) throws ApiException;
        void complete(String jobId, String leaseToken, String deliveryConfirmation) throws ApiException;
        void reconcile(String jobId, int attemptNumber, String leaseToken, String deliveryConfirmation) throws ApiException;
        void fail(String jobId, String leaseToken, String errorCode, String errorMessage) throws ApiException;
    }

    interface JournalStore {
        JSONObject load();
        void save(JSONObject journal) throws Exception;
        void clear();
    }

    interface GenerationCheck {
        boolean isCurrent();
    }

    static final class ApiException extends Exception {
        final int statusCode;
        final boolean transientError;
        ApiException(int statusCode, String message, boolean transientError) {
            super(message);
            this.statusCode = statusCode;
            this.transientError = transientError;
        }
    }

    static final class CycleResult {
        final boolean processedJob;
        final String lastError;
        CycleResult(boolean processedJob, String lastError) {
            this.processedJob = processedJob;
            this.lastError = lastError;
        }
    }

    private final ApiClient api;
    private final PrintTransport transport;
    private final JournalStore journalStore;
    private final GenerationCheck generationCheck;
    private final long leaseRenewIntervalMs;
    private final long conservativeMarginMs;

    PrintWorkerCore(ApiClient api, PrintTransport transport, JournalStore journalStore, GenerationCheck generationCheck) {
        this(api, transport, journalStore, generationCheck, 20_000L, CONSERVATIVE_LEASE_MARGIN_MS);
    }

    PrintWorkerCore(
        ApiClient api,
        PrintTransport transport,
        JournalStore journalStore,
        GenerationCheck generationCheck,
        long leaseRenewIntervalMs
    ) {
        this(api, transport, journalStore, generationCheck, leaseRenewIntervalMs, CONSERVATIVE_LEASE_MARGIN_MS);
    }

    PrintWorkerCore(
        ApiClient api,
        PrintTransport transport,
        JournalStore journalStore,
        GenerationCheck generationCheck,
        long leaseRenewIntervalMs,
        long conservativeMarginMs
    ) {
        this.api = api;
        this.transport = transport;
        this.journalStore = journalStore;
        this.generationCheck = generationCheck;
        this.leaseRenewIntervalMs = Math.max(20L, leaseRenewIntervalMs);
        this.conservativeMarginMs = Math.max(50L, conservativeMarginMs);
    }

    static String sha256Hex(byte[] bytes) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] hash = digest.digest(bytes);
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    static boolean isValidAuthorizeResponse(JSONObject authResp, String expectedJobId, int expectedAttemptNumber) {
        if (authResp == null) return false;
        if (!authResp.has("ok") || !authResp.optBoolean("ok", false)) return false;
        if (!authResp.has("alreadyAuthorized") || authResp.optBoolean("alreadyAuthorized", true)) return false;
        if (!expectedJobId.equals(authResp.optString("jobId", ""))) return false;
        return authResp.has("attemptNumber") && authResp.optInt("attemptNumber", -1) == expectedAttemptNumber;
    }

    private static long remainingLeaseMs(long deadlineNanos) {
        return TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime());
    }

    /**
     * Reconciles any interrupted attempt from the durable journal BEFORE claiming new work.
     * Refuses to reconcile journals belonging to another agent or context.
     */
    boolean reconcilePendingJournal(String expectedAgentId, String expectedContextKey) {
        if (!generationCheck.isCurrent()) return false;
        JSONObject journal = journalStore.load();
        if (journal == null) return true;

        String jAgentId = journal.optString("agentId", "");
        String jContextKey = journal.optString("contextKey", "");
        if ((expectedAgentId != null && !expectedAgentId.isEmpty() && !expectedAgentId.equals(jAgentId))
            || (expectedContextKey != null && !expectedContextKey.isEmpty() && !expectedContextKey.equals(jContextKey))) {
            return true;
        }

        String jobId = journal.optString("jobId", "");
        String phase = journal.optString("phase", "");
        String leaseToken = journal.optString("leaseToken", "");
        int attemptNumber = journal.optInt("attemptNumber", 0);

        if (jobId.isEmpty() || leaseToken.isEmpty() || attemptNumber <= 0) {
            journalStore.clear();
            return true;
        }

        try {
            if ("bytes_delivered".equals(phase)) {
                api.reconcile(jobId, attemptNumber, leaseToken, "device_handoff");
                journalStore.clear();
                return true;
            }
            if ("dispatch_authorized".equals(phase)) {
                api.fail(jobId, leaseToken, "PROCESS_RESTARTED_AFTER_DISPATCH_AUTH", "Aplicativo reiniciado após autorização de envio.");
                journalStore.clear();
                return true;
            }
            journalStore.clear();
            return true;
        } catch (ApiException e) {
            if (e.statusCode == 401 || e.statusCode == 403 || e.transientError) {
                return false;
            }
            if (e.statusCode == 404 || e.statusCode == 409) {
                journalStore.clear();
                return true;
            }
            return false;
        }
    }

    CycleResult runOnce(String expectedPrinterId) {
        return runOnce(expectedPrinterId, "", "");
    }

    CycleResult runOnce(String expectedPrinterId, String expectedAgentId, String expectedContextKey) {
        if (!generationCheck.isCurrent()) {
            return new CycleResult(false, "CONTEXT_INVALIDATED");
        }
        if (!reconcilePendingJournal(expectedAgentId, expectedContextKey)) {
            return new CycleResult(false, "RECONCILE_DEFERRED");
        }
        if (!generationCheck.isCurrent()) {
            return new CycleResult(false, "CONTEXT_INVALIDATED");
        }

        final long claimStartNanos = System.nanoTime();
        JSONObject claimResp;
        try {
            claimResp = api.claimOne(null);
        } catch (ApiException e) {
            return new CycleResult(false, e.getMessage());
        }

        JSONArray jobs = claimResp != null ? claimResp.optJSONArray("jobs") : null;
        if (jobs == null || jobs.length() == 0) {
            return new CycleResult(false, null);
        }

        JSONObject job = jobs.optJSONObject(0);
        if (job == null) {
            return new CycleResult(false, null);
        }

        String jobId = job.optString("id", "");
        String printerId = job.optString("printerId", "");
        String connectionType = job.optString("connectionType", "");
        String connectionTarget = job.optString("connectionTarget", "");
        String leaseToken = job.optString("leaseToken", "");
        int attemptNumber = job.optInt("attemptNumber", job.optInt("attemptCount", 1));
        String base64 = job.optString("escposPayloadBase64", "");
        String expectedSha = job.optString("payloadSha256", "");

        if (!"bluetooth_classic".equals(connectionType)) {
            safeFailBeforeDispatch(jobId, leaseToken, "UNSUPPORTED_TRANSPORT", "Agente Android aceita somente transporte bluetooth_classic");
            return new CycleResult(true, "UNSUPPORTED_TRANSPORT");
        }

        if (expectedPrinterId != null && !expectedPrinterId.isEmpty() && !expectedPrinterId.equals(printerId)) {
            safeFailBeforeDispatch(jobId, leaseToken, "PRINTER_NOT_SELECTED", "Impressora diferente da selecionada no aparelho");
            return new CycleResult(true, "PRINTER_NOT_SELECTED");
        }

        byte[] rawBytes;
        try {
            rawBytes = Base64.getDecoder().decode(base64);
            String actualSha = sha256Hex(rawBytes);
            if (!actualSha.equalsIgnoreCase(expectedSha)) {
                safeFailBeforeDispatch(jobId, leaseToken, "PAYLOAD_SHA256_MISMATCH", "Integridade do payload ESC/POS falhou");
                return new CycleResult(true, "PAYLOAD_SHA256_MISMATCH");
            }
        } catch (Exception e) {
            safeFailBeforeDispatch(jobId, leaseToken, "INVALID_PAYLOAD", "Payload ESC/POS inválido");
            return new CycleResult(true, "INVALID_PAYLOAD");
        }

        if (!generationCheck.isCurrent()) {
            safeFailBeforeDispatch(jobId, leaseToken, "CONTEXT_CHANGED", "Contexto alterado antes da conexão Bluetooth");
            return new CycleResult(true, "CONTEXT_CHANGED");
        }

        final AtomicLong leaseDeadlineNanos = new AtomicLong(
            claimStartNanos + TimeUnit.MILLISECONDS.toNanos(LEASE_DURATION_MS)
        );
        final AtomicBoolean leaseLost = new AtomicBoolean(false);
        ScheduledExecutorService renewExecutor = Executors.newSingleThreadScheduledExecutor();
        ScheduledFuture<?> renewFuture = renewExecutor.scheduleWithFixedDelay(() -> {
            if (!generationCheck.isCurrent() || leaseLost.get()) {
                transport.close();
                return;
            }
            long renewReqStart = System.nanoTime();
            try {
                api.renewLease(jobId, leaseToken, 60);
                long newDeadline = renewReqStart + TimeUnit.MILLISECONDS.toNanos(LEASE_DURATION_MS);
                leaseDeadlineNanos.accumulateAndGet(newDeadline, Math::max);
            } catch (ApiException e) {
                if (e.statusCode == 401 || e.statusCode == 403 || e.statusCode == 409) {
                    leaseLost.set(true);
                    transport.close();
                } else if (remainingLeaseMs(leaseDeadlineNanos.get()) < conservativeMarginMs) {
                    leaseLost.set(true);
                    transport.close();
                }
            }
        }, leaseRenewIntervalMs, leaseRenewIntervalMs, TimeUnit.MILLISECONDS);

        try {
            // 1. Connect Bluetooth BEFORE requesting dispatch authorization
            try {
                transport.connect(connectionTarget, 8000);
            } catch (IOException e) {
                safeFailBeforeDispatch(jobId, leaseToken, "BLUETOOTH_CONNECT_FAILED", e.getMessage());
                return new CycleResult(true, e.getMessage());
            }

            if (!generationCheck.isCurrent()
                || leaseLost.get()
                || remainingLeaseMs(leaseDeadlineNanos.get()) < conservativeMarginMs) {
                transport.close();
                safeFailBeforeDispatch(jobId, leaseToken, "CONTEXT_OR_LEASE_LOST", "Contexto ou prazo do lease insuficiente antes da autorização");
                return new CycleResult(true, "CONTEXT_OR_LEASE_LOST");
            }

            // 2. Request durable dispatch authorization from server BEFORE writing first byte
            try {
                JSONObject authResp = api.authorizeDispatch(jobId, leaseToken, attemptNumber, printerId, expectedSha);
                if (!isValidAuthorizeResponse(authResp, jobId, attemptNumber)) {
                    transport.close();
                    safeFailBeforeDispatch(jobId, leaseToken, "DISPATCH_AUTH_INVALID_RESPONSE", "Resposta de autorização ausente, já autorizada ou divergente");
                    return new CycleResult(true, "DISPATCH_AUTH_INVALID_RESPONSE");
                }
                JSONObject journal = new JSONObject();
                journal.put("agentId", expectedAgentId != null ? expectedAgentId : "");
                journal.put("contextKey", expectedContextKey != null ? expectedContextKey : "");
                journal.put("jobId", jobId);
                journal.put("attemptNumber", attemptNumber);
                journal.put("leaseToken", leaseToken);
                journal.put("phase", "dispatch_authorized");
                journalStore.save(journal);
            } catch (Exception e) {
                transport.close();
                if (e instanceof ApiException) {
                    safeFailBeforeDispatch(jobId, leaseToken, "DISPATCH_AUTH_REJECTED", e.getMessage());
                } else {
                    safeFailBeforeDispatch(jobId, leaseToken, "JOURNAL_WRITE_FAILED", "Falha ao persistir journal local");
                }
                return new CycleResult(true, e.getMessage());
            }

            // R03: Re-validate context, leaseLost and remaining lease deadline IMMEDIATELY BEFORE first byte!
            if (!generationCheck.isCurrent()
                || leaseLost.get()
                || remainingLeaseMs(leaseDeadlineNanos.get()) < conservativeMarginMs) {
                transport.close();
                safeFailBeforeDispatch(jobId, leaseToken, "LEASE_OR_CONTEXT_LOST_AFTER_AUTH", "Prazo de lease ou contexto perdido após autorização; envio abortado");
                journalStore.clear();
                return new CycleResult(true, "LEASE_OR_CONTEXT_LOST_AFTER_AUTH");
            }

            // 3. Write raw ESC/POS bytes to Bluetooth socket
            try {
                transport.write(rawBytes, 12000);
            } catch (IOException e) {
                transport.close();
                try {
                    api.fail(jobId, leaseToken, "BLUETOOTH_WRITE_FAILED", e.getMessage());
                    journalStore.clear();
                } catch (ApiException ignored) {
                    // Keep dispatch_authorized in journal so next loop reports failure/indeterminate
                }
                return new CycleResult(true, e.getMessage());
            }

            // 4. Persist bytes_delivered locally BEFORE calling complete()
            try {
                JSONObject journal = new JSONObject();
                journal.put("agentId", expectedAgentId != null ? expectedAgentId : "");
                journal.put("contextKey", expectedContextKey != null ? expectedContextKey : "");
                journal.put("jobId", jobId);
                journal.put("attemptNumber", attemptNumber);
                journal.put("leaseToken", leaseToken);
                journal.put("phase", "bytes_delivered");
                journalStore.save(journal);
            } catch (Exception ignored) {
            }

            // 5. Confirm completion on server (if transient failure or expired lease, journal keeps bytes_delivered for reconcile)
            try {
                api.complete(jobId, leaseToken, "device_handoff");
                journalStore.clear();
            } catch (ApiException e) {
                if (e.statusCode == 409) {
                    try {
                        api.reconcile(jobId, attemptNumber, leaseToken, "device_handoff");
                        journalStore.clear();
                        return new CycleResult(true, null);
                    } catch (ApiException recErr) {
                        if (!recErr.transientError && recErr.statusCode != 401 && recErr.statusCode != 403) {
                            journalStore.clear();
                        }
                    }
                } else if (!e.transientError && e.statusCode != 401 && e.statusCode != 403) {
                    journalStore.clear();
                }
                return new CycleResult(true, e.getMessage());
            }

            return new CycleResult(true, null);
        } finally {
            renewFuture.cancel(false);
            renewExecutor.shutdownNow();
        }
    }

    private void safeFailBeforeDispatch(String jobId, String leaseToken, String code, String message) {
        try {
            api.fail(jobId, leaseToken, code, message != null ? message : code);
        } catch (ApiException ignored) {
        }
    }
}

package com.pedehub.gestor;

import java.io.IOException;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Pure operational protocol engine for Android Bluetooth printing.
 * Decoupled from Android Context/Service so it can be unit-tested with fake transports and APIs.
 */
final class PrintWorkerCore {
    interface ApiClient {
        JSONObject claimOne(String destination) throws ApiException;
        JSONObject authorizeDispatch(String jobId, String leaseToken, int attemptNumber, String printerId, String payloadSha256) throws ApiException;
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

    PrintWorkerCore(ApiClient api, PrintTransport transport, JournalStore journalStore, GenerationCheck generationCheck) {
        this.api = api;
        this.transport = transport;
        this.journalStore = journalStore;
        this.generationCheck = generationCheck;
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

    /**
     * Reconciles any interrupted attempt from the durable journal BEFORE claiming new work.
     * Never re-sends bytes based on a previously persisted dispatch_authorized state.
     */
    boolean reconcilePendingJournal() {
        if (!generationCheck.isCurrent()) return false;
        JSONObject journal = journalStore.load();
        if (journal == null) return true;

        String jobId = journal.optString("jobId", "");
        String phase = journal.optString("phase", "");
        String leaseToken = journal.optString("leaseToken", "");
        int attemptNumber = journal.optInt("attemptNumber", 0);

        if (jobId.isEmpty() || attemptNumber <= 0) {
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
                // Process died after dispatch authorization without confirmed byte delivery.
                // Report failure so server transitions to indeterminate; never re-send!
                try {
                    api.fail(jobId, leaseToken, "PROCESS_RESTARTED_AFTER_DISPATCH_AUTH", "Aplicativo reiniciado após autorização de envio.");
                } catch (ApiException e) {
                    if (e.transientError) return false;
                }
                journalStore.clear();
                return true;
            }
            journalStore.clear();
            return true;
        } catch (ApiException e) {
            if (!e.transientError) {
                // 409/404: already resolved or superseded; safe to clear local journal
                journalStore.clear();
                return true;
            }
            return false;
        }
    }

    CycleResult runOnce(String expectedPrinterId) {
        if (!generationCheck.isCurrent()) {
            return new CycleResult(false, "CONTEXT_INVALIDATED");
        }
        if (!reconcilePendingJournal()) {
            return new CycleResult(false, "RECONCILE_DEFERRED");
        }
        if (!generationCheck.isCurrent()) {
            return new CycleResult(false, "CONTEXT_INVALIDATED");
        }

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

        // 1. Connect Bluetooth BEFORE requesting dispatch authorization
        try {
            transport.connect(connectionTarget, 8000);
        } catch (IOException e) {
            safeFailBeforeDispatch(jobId, leaseToken, "BLUETOOTH_CONNECT_FAILED", e.getMessage());
            return new CycleResult(true, e.getMessage());
        }

        if (!generationCheck.isCurrent()) {
            transport.close();
            safeFailBeforeDispatch(jobId, leaseToken, "CONTEXT_CHANGED", "Contexto alterado antes da autorização de envio");
            return new CycleResult(true, "CONTEXT_CHANGED");
        }

        // 2. Request durable dispatch authorization from server BEFORE writing first byte
        try {
            JSONObject authResp = api.authorizeDispatch(jobId, leaseToken, attemptNumber, printerId, expectedSha);
            if (authResp != null && authResp.optBoolean("alreadyAuthorized", false)) {
                // Never re-send bytes based on an already-authorized state without local completion proof
                transport.close();
                safeFailBeforeDispatch(jobId, leaseToken, "ALREADY_AUTHORIZED_ABORTED", "Envio já autorizado anteriormente; abortado para evitar duplicidade");
                return new CycleResult(true, "ALREADY_AUTHORIZED_ABORTED");
            }
            JSONObject journal = new JSONObject();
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

        // 3. Write raw ESC/POS bytes to Bluetooth socket
        try {
            transport.write(rawBytes, 12000);
        } catch (IOException e) {
            transport.close();
            // Server already knows dispatch was authorized -> fail() transitions job to indeterminate!
            try {
                api.fail(jobId, leaseToken, "BLUETOOTH_WRITE_FAILED", e.getMessage());
                journalStore.clear();
            } catch (ApiException ignored) {
                // Leave dispatch_authorized in journal so next loop reports failure/indeterminate
            }
            return new CycleResult(true, e.getMessage());
        }

        // 4. Persist bytes_delivered locally BEFORE calling complete()
        try {
            JSONObject journal = new JSONObject();
            journal.put("jobId", jobId);
            journal.put("attemptNumber", attemptNumber);
            journal.put("leaseToken", leaseToken);
            journal.put("phase", "bytes_delivered");
            journalStore.save(journal);
        } catch (Exception ignored) {
        }

        // 5. Confirm completion on server (if transient failure, journal keeps bytes_delivered for reconcile)
        try {
            api.complete(jobId, leaseToken, "device_handoff");
            journalStore.clear();
        } catch (ApiException e) {
            if (!e.transientError) {
                journalStore.clear();
            }
            return new CycleResult(true, e.getMessage());
        }

        return new CycleResult(true, null);
    }

    private void safeFailBeforeDispatch(String jobId, String leaseToken, String code, String message) {
        try {
            api.fail(jobId, leaseToken, code, message != null ? message : code);
        } catch (ApiException ignored) {
        }
    }
}

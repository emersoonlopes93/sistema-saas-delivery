package com.pedehub.gestor;

import static org.junit.Assert.*;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class PrintWorkerCoreTest {
    private static class FakeTransport implements PrintTransport {
        boolean connected = false;
        boolean failConnect = false;
        boolean failWrite = false;
        final List<byte[]> written = new ArrayList<>();

        @Override public void connect(String targetAddress, int timeoutMs) throws IOException {
            if (failConnect) throw new IOException("Connect failed");
            connected = true;
        }
        @Override public void write(byte[] escposBytes, int timeoutMs) throws IOException {
            if (failWrite) throw new IOException("Write failed");
            written.add(escposBytes);
        }
        @Override public void close() { connected = false; }
        @Override public boolean isConnected() { return connected; }
    }

    private static final class InMemoryJournal implements PrintWorkerCore.JournalStore {
        JSONObject current;
        @Override public JSONObject load() { return current; }
        @Override public void save(JSONObject journal) { current = journal; }
        @Override public void clear() { current = null; }
    }

    private static final class FakeApi implements PrintWorkerCore.ApiClient {
        JSONObject nextClaim;
        boolean failCompleteTransient = false;
        boolean expireCompleteLease = false;
        boolean returnAlreadyAuthorized = false;
        boolean omitJobIdInAuth = false;
        boolean failRenewLease = false;
        final List<String> calls = new ArrayList<>();

        @Override public JSONObject claimOne(String destination) {
            calls.add("claim");
            JSONObject r = nextClaim;
            nextClaim = null;
            return r;
        }
        @Override public JSONObject authorizeDispatch(String jobId, String leaseToken, int attemptNumber, String printerId, String payloadSha256) {
            calls.add("authorize:" + jobId);
            JSONObject o = new JSONObject();
            try {
                o.put("ok", true);
                o.put("alreadyAuthorized", returnAlreadyAuthorized);
                if (!omitJobIdInAuth) o.put("jobId", jobId);
                o.put("attemptNumber", attemptNumber);
            } catch (Exception ignored) {}
            return o;
        }
        @Override public JSONObject renewLease(String jobId, String leaseToken, int leaseSeconds) throws PrintWorkerCore.ApiException {
            calls.add("renew:" + jobId);
            if (failRenewLease) throw new PrintWorkerCore.ApiException(409, "Expired", false);
            return new JSONObject();
        }
        @Override public void complete(String jobId, String leaseToken, String deliveryConfirmation) throws PrintWorkerCore.ApiException {
            calls.add("complete:" + jobId);
            if (failCompleteTransient) throw new PrintWorkerCore.ApiException(503, "Offline", true);
            if (expireCompleteLease) throw new PrintWorkerCore.ApiException(409, "Expired", false);
        }
        @Override public void reconcile(String jobId, int attemptNumber, String leaseToken, String deliveryConfirmation) {
            calls.add("reconcile:" + jobId + ":" + attemptNumber);
        }
        @Override public void fail(String jobId, String leaseToken, String errorCode, String errorMessage) {
            calls.add("fail:" + jobId + ":" + errorCode);
        }
    }

    private JSONObject makeJob(byte[] bytes, String shaOverride) throws Exception {
        JSONObject job = new JSONObject();
        job.put("id", "job-1");
        job.put("printerId", "printer-1");
        job.put("connectionType", "bluetooth_classic");
        job.put("connectionTarget", "AA:BB:CC:DD:EE:FF");
        job.put("leaseToken", "lease-1");
        job.put("attemptNumber", 1);
        job.put("escposPayloadBase64", Base64.getEncoder().encodeToString(bytes));
        job.put("payloadSha256", shaOverride != null ? shaOverride : PrintWorkerCore.sha256Hex(bytes));
        JSONArray arr = new JSONArray();
        arr.put(job);
        JSONObject resp = new JSONObject();
        resp.put("jobs", arr);
        return resp;
    }

    @Test
    public void happyPathConnectsAuthorizesWritesAndCompletes() throws Exception {
        FakeApi api = new FakeApi();
        byte[] payload = new byte[] { 0x1B, 0x40, 0x41, 0x0A };
        api.nextClaim = makeJob(payload, null);
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertNull(res.lastError);
        assertEquals(1, transport.written.size());
        assertArrayEquals(payload, transport.written.get(0));
        assertNull(journal.load());
        assertEquals("complete:job-1", api.calls.get(api.calls.size() - 1));
    }

    @Test
    public void hashMismatchFailsBeforeDispatchAuthorization() throws Exception {
        FakeApi api = new FakeApi();
        api.nextClaim = makeJob(new byte[] { 0x1B, 0x40 }, "0".repeat(64));
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertEquals("PAYLOAD_SHA256_MISMATCH", res.lastError);
        assertEquals(0, transport.written.size());
        assertFalse(api.calls.contains("authorize:job-1"));
        assertTrue(api.calls.contains("fail:job-1:PAYLOAD_SHA256_MISMATCH"));
    }

    @Test
    public void lostCompleteResponseReconcilesWithoutResendingBytes() throws Exception {
        FakeApi api = new FakeApi();
        byte[] payload = new byte[] { 0x1B, 0x40, 0x42 };
        api.nextClaim = makeJob(payload, null);
        api.failCompleteTransient = true;
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        core.runOnce("printer-1");

        assertNotNull(journal.load());
        assertEquals("bytes_delivered", journal.load().getString("phase"));
        assertEquals(1, transport.written.size());

        // Next cycle reconciles without claiming or writing again
        api.failCompleteTransient = false;
        core.runOnce("printer-1");
        assertTrue(api.calls.contains("reconcile:job-1:1"));
        assertEquals(1, transport.written.size());
        assertNull(journal.load());
    }

    @Test
    public void crashAfterDispatchAuthReportsFailureWithoutResending() throws Exception {
        FakeApi api = new FakeApi();
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();
        JSONObject interrupted = new JSONObject();
        interrupted.put("jobId", "job-9");
        interrupted.put("attemptNumber", 1);
        interrupted.put("leaseToken", "lease-9");
        interrupted.put("phase", "dispatch_authorized");
        journal.save(interrupted);

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        core.runOnce("printer-1");

        assertEquals(0, transport.written.size());
        assertTrue(api.calls.contains("fail:job-9:PROCESS_RESTARTED_AFTER_DISPATCH_AUTH"));
        assertNull(journal.load());
    }

    @Test
    public void invalidatedContextAbortsBeforeClaim() {
        FakeApi api = new FakeApi();
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> false);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertFalse(res.processedJob);
        assertEquals("CONTEXT_INVALIDATED", res.lastError);
        assertTrue(api.calls.isEmpty());
    }

    @Test
    public void alreadyAuthorizedResponseAbortsWithoutWritingBytes() throws Exception {
        FakeApi api = new FakeApi();
        api.returnAlreadyAuthorized = true;
        api.nextClaim = makeJob(new byte[] { 0x1B, 0x40 }, null);
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertEquals("DISPATCH_AUTH_INVALID_RESPONSE", res.lastError);
        assertEquals(0, transport.written.size());
    }

    @Test
    public void crossAgentJournalIsNotReconciledWithDifferentAgentCredentials() throws Exception {
        FakeApi api = new FakeApi();
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();
        JSONObject foreign = new JSONObject();
        foreign.put("agentId", "agent-other");
        foreign.put("contextKey", "t1:s1:u1");
        foreign.put("jobId", "job-foreign");
        foreign.put("attemptNumber", 1);
        foreign.put("leaseToken", "lease-foreign");
        foreign.put("phase", "bytes_delivered");
        journal.save(foreign);

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        core.runOnce("printer-1", "agent-current", "t1:s2:u1");

        assertFalse(api.calls.stream().anyMatch(c -> c.startsWith("reconcile:")));
        assertNotNull(journal.load());
    }

    @Test
    public void expiredCompleteTriggersImmediateReconcileWithoutResending() throws Exception {
        FakeApi api = new FakeApi();
        api.expireCompleteLease = true;
        byte[] payload = new byte[] { 0x1B, 0x40, 0x45 };
        api.nextClaim = makeJob(payload, null);
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1", "agent-1", "t1:s1:u1");

        assertNull(res.lastError);
        assertEquals(1, transport.written.size());
        assertTrue(api.calls.contains("reconcile:job-1:1"));
        assertNull(journal.load());
    }

    @Test
    public void malformedAuthorizeResponseWithoutJobIdAbortsBeforeWriting() throws Exception {
        FakeApi api = new FakeApi();
        api.omitJobIdInAuth = true;
        api.nextClaim = makeJob(new byte[] { 0x1B, 0x40 }, null);
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertEquals("DISPATCH_AUTH_INVALID_RESPONSE", res.lastError);
        assertEquals(0, transport.written.size());
    }

    @Test
    public void leaseLossDuringConnectClosesTransportAndAbortsBeforeAuthorize() throws Exception {
        FakeApi api = new FakeApi();
        api.failRenewLease = true;
        api.nextClaim = makeJob(new byte[] { 0x1B, 0x40 }, null);
        FakeTransport transport = new FakeTransport() {
            @Override public void connect(String targetAddress, int timeoutMs) throws IOException {
                super.connect(targetAddress, timeoutMs);
                try { Thread.sleep(120); } catch (InterruptedException ignored) {}
            }
        };
        InMemoryJournal journal = new InMemoryJournal();

        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true, 30L, 5000L);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertEquals("CONTEXT_OR_LEASE_LOST", res.lastError);
        assertEquals(0, transport.written.size());
        assertFalse(api.calls.contains("authorize:job-1"));
        assertFalse(transport.connected);
    }

    @Test
    public void insufficientRemainingLeaseAfterAuthAbortsBeforeWrite() throws Exception {
        FakeApi api = new FakeApi();
        api.nextClaim = makeJob(new byte[] { 0x1B, 0x40 }, null);
        FakeTransport transport = new FakeTransport();
        InMemoryJournal journal = new InMemoryJournal();

        // conservativeMarginMs = 70_000 > 60_000ms lease -> remaining time is insufficient after authorize
        PrintWorkerCore core = new PrintWorkerCore(api, transport, journal, () -> true, 20_000L, 70_000L);
        PrintWorkerCore.CycleResult res = core.runOnce("printer-1");

        assertTrue(res.processedJob);
        assertEquals("CONTEXT_OR_LEASE_LOST", res.lastError);
        assertEquals(0, transport.written.size());
        assertFalse(api.calls.contains("authorize:job-1"));
    }
}

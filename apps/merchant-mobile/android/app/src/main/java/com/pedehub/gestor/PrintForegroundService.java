package com.pedehub.gestor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Foreground Service (connectedDevice) for autonomous Bluetooth ESC/POS printing.
 * R04: Exclusive immutable WorkerRun identity per execution; never overlaps workers or leaks stale callbacks.
 */
public class PrintForegroundService extends Service {
    static final int NOTIFICATION_ID = 41001;
    static final String CHANNEL_ID = "pedehub_print_service";
    static final String ACTION_START = "com.pedehub.gestor.action.START_PRINT_SERVICE";
    static final String ACTION_STOP = "com.pedehub.gestor.action.STOP_PRINT_SERVICE";
    static final String ACTION_WAKE = "com.pedehub.gestor.action.WAKE_PRINT_SERVICE";

    private static final Object STATE_LOCK = new Object();
    private static final AtomicLong RUN_SEQ = new AtomicLong(0L);

    private static volatile boolean running = false;
    private static volatile String workerState = "stopped"; // stopped | starting | stopping_pending | running | backoff | revoked | permission_revoked
    private static volatile String apiState = "unknown";    // unknown | online | offline | unauthorized
    private static volatile String bluetoothState = "unknown";
    private static volatile String printerState = "idle";   // idle | connected | printing | error
    private static volatile String lastCommunicationAt = null;
    private static volatile String lastError = null;
    private static volatile PrintForegroundService activeInstance = null;

    private final ExecutorService startCoordinator = Executors.newSingleThreadExecutor();
    private volatile WorkerRun activeRun = null;
    private PrintAgentVault vault;

    private static final class WorkerRun {
        final long runId;
        final long generation;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final Object wakeLock = new Object();
        volatile boolean wakeRequested = false;
        final BluetoothEscPosTransport transport;
        Thread thread;

        WorkerRun(long runId, long generation, Context context) {
            this.runId = runId;
            this.generation = generation;
            this.transport = new BluetoothEscPosTransport(context);
        }

        void cancel() {
            cancelled.set(true);
            wake();
            transport.close();
        }

        void wake() {
            synchronized (wakeLock) {
                wakeRequested = true;
                wakeLock.notifyAll();
            }
        }
    }

    static JSONObject getStatusSnapshot(Context context) {
        PrintAgentVault v = new PrintAgentVault(context.getApplicationContext());
        JSONObject cred = v.loadCredential();
        JSONObject out = new JSONObject();
        try {
            out.put("running", running);
            out.put("workerState", workerState);
            out.put("apiState", apiState);
            out.put("bluetoothState", evaluateBluetoothState(context));
            out.put("printerState", printerState);
            out.put("lastCommunicationAt", lastCommunicationAt == null ? JSONObject.NULL : lastCommunicationAt);
            out.put("lastError", lastError == null ? JSONObject.NULL : lastError);
            out.put("hasCredential", cred != null && !cred.optString("token", "").isEmpty());
            out.put("contextKey", cred == null ? JSONObject.NULL : cred.optString("contextKey", ""));
            out.put("agentId", cred == null ? JSONObject.NULL : cred.optString("agentId", ""));
            out.put("selectedPrinterId", cred == null ? JSONObject.NULL : cred.optString("printerId", ""));
            out.put("selectedPrinterName", cred == null ? JSONObject.NULL : cred.optString("printerName", ""));
            out.put("selectedPrinterMac", cred == null ? JSONObject.NULL : cred.optString("printerMac", ""));
        } catch (Exception ignored) {
        }
        return out;
    }

    static String evaluateBluetoothState(Context context) {
        if (Build.VERSION.SDK_INT >= 31 && ContextCompat.checkSelfPermission(context, android.Manifest.permission.BLUETOOTH_CONNECT)
            != PackageManager.PERMISSION_GRANTED) {
            return "permission_denied";
        }
        BluetoothManager mgr = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = mgr != null ? mgr.getAdapter() : BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) return "unavailable";
        return adapter.isEnabled() ? "enabled" : "disabled";
    }

    static void requestStopFromContextChange(Context context) {
        PrintAgentVault v = new PrintAgentVault(context.getApplicationContext());
        v.bumpGenerationAndClearCredentials();
        PrintForegroundService inst = activeInstance;
        if (inst != null) {
            inst.stopRunAndService("stopped");
        } else {
            context.stopService(new Intent(context, PrintForegroundService.class));
        }
        synchronized (STATE_LOCK) {
            running = false;
            workerState = "stopped";
            apiState = "unknown";
            printerState = "idle";
            lastError = null;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        vault = new PrintAgentVault(this);
        activeInstance = this;
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            stopRunAndService("stopped");
            return START_NOT_STICKY;
        }

        if (ACTION_WAKE.equals(action)) {
            WorkerRun run = activeRun;
            if (run != null && !run.cancelled.get()) {
                run.wake();
            }
            return START_NOT_STICKY;
        }

        JSONObject cred = vault.loadCredential();
        if (cred == null || cred.optString("token", "").isEmpty() || cred.optString("apiBaseUrl", "").isEmpty()) {
            stopRunAndService("stopped");
            return START_NOT_STICKY;
        }

        startForegroundWithType(buildNotification("Modo de impressão ativo"));

        final long currentGen = vault.getGeneration();
        synchronized (STATE_LOCK) {
            WorkerRun existing = activeRun;
            if (existing != null && !existing.cancelled.get() && existing.generation == currentGen
                && existing.thread != null && existing.thread.isAlive()) {
                existing.wake();
                return START_NOT_STICKY;
            }
            if (existing != null) {
                existing.cancel();
            }
            workerState = existing != null && existing.thread != null && existing.thread.isAlive()
                ? "stopping_pending"
                : "starting";
            running = true;
            lastError = null;
        }

        // Coordinate transition off main thread: never start a new worker while previous thread is still alive
        startCoordinator.execute(() -> {
            WorkerRun prev;
            synchronized (STATE_LOCK) {
                prev = activeRun;
            }
            if (prev != null && prev.thread != null && prev.thread.isAlive()) {
                prev.cancel();
                try {
                    prev.thread.join(3000L);
                } catch (InterruptedException ignored) {
                }
                if (prev.thread.isAlive()) {
                    synchronized (STATE_LOCK) {
                        workerState = "stopping_pending";
                        running = false;
                        lastError = "Execução anterior ainda encerrando I/O; tente novamente em instantes.";
                    }
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    stopSelf();
                    return;
                }
            }

            if (vault.getGeneration() != currentGen) {
                return;
            }

            WorkerRun nextRun = new WorkerRun(RUN_SEQ.incrementAndGet(), currentGen, this);
            synchronized (STATE_LOCK) {
                activeRun = nextRun;
                running = true;
                workerState = "starting";
            }
            nextRun.thread = new Thread(() -> runWorkerLoop(nextRun), "PedeHubPrintWorker-" + nextRun.runId);
            nextRun.thread.start();
        });

        return START_NOT_STICKY;
    }

    private void startForegroundWithType(Notification notification) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createNotificationChannel() {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Impressora Bluetooth PedeHub",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Mantém a conexão operacional com a impressora térmica Bluetooth.");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification(String statusText) {
        Intent openApp = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this, 41001, openApp, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(this, PrintForegroundService.class).setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(
            this, 41002, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_pedehub)
            .setContentTitle("PedeHub Impressão")
            .setContentText(statusText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(contentIntent)
            .addAction(0, "Parar", stopPending)
            .build();
    }

    private void updateNotificationIfCurrent(WorkerRun run, String text) {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null && activeRun == run && !run.cancelled.get() && running) {
            manager.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    private void stopRunAndService(String finalState) {
        synchronized (STATE_LOCK) {
            if (activeRun != null) {
                activeRun.cancel();
            }
            running = false;
            workerState = finalState;
            printerState = "idle";
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void finishRunIfCurrent(WorkerRun run, String finalState) {
        synchronized (STATE_LOCK) {
            if (activeRun != run) {
                return;
            }
            running = false;
            workerState = finalState;
            printerState = "idle";
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void runWorkerLoop(WorkerRun run) {
        long lastHeartbeatMs = 0L;
        long backoffMs = 3000L;

        HttpPrintApi api = new HttpPrintApi();

        try {
            while (!run.cancelled.get() && vault.getGeneration() == run.generation && activeRun == run) {
                String btState = evaluateBluetoothState(this);
                if (activeRun == run) bluetoothState = btState;
                if ("permission_denied".equals(btState)) {
                    if (activeRun == run) lastError = "Permissão Bluetooth revogada pelo sistema.";
                    finishRunIfCurrent(run, "permission_revoked");
                    break;
                }

                JSONObject cred = vault.loadCredential();
                if (cred == null || cred.optString("token", "").isEmpty()) {
                    finishRunIfCurrent(run, "stopped");
                    break;
                }

                api.configure(cred.optString("apiBaseUrl", ""), cred.optString("token", ""));
                String selectedPrinterId = cred.optString("printerId", "");
                String selectedPrinterName = cred.optString("printerName", "Impressora Bluetooth");
                String agentId = cred.optString("agentId", "");
                String contextKey = cred.optString("contextKey", "");

                PrintWorkerCore core = new PrintWorkerCore(
                    api,
                    run.transport,
                    new PrintWorkerCore.JournalStore() {
                        @Override public JSONObject load() { return vault.loadJournalForAgent(agentId); }
                        @Override public void save(JSONObject j) throws Exception {
                            if (!vault.saveJournalIfGenerationMatches(run.generation, agentId, j)) {
                                throw new IllegalStateException("Context generation changed");
                            }
                        }
                        @Override public void clear() { vault.clearJournalIfGenerationMatches(run.generation, agentId); }
                    },
                    () -> !run.cancelled.get() && vault.getGeneration() == run.generation && activeRun == run
                );

                long now = System.currentTimeMillis();
                if (now - lastHeartbeatMs >= 20000L) {
                    try {
                        JSONArray detected = new JSONArray();
                        if (!selectedPrinterName.isEmpty()) detected.put(selectedPrinterName);
                        api.heartbeat(detected);
                        lastHeartbeatMs = now;
                        if (activeRun == run) {
                            apiState = "online";
                            lastCommunicationAt = Instant.now().toString();
                        }
                    } catch (PrintWorkerCore.ApiException e) {
                        if (e.statusCode == 401 || e.statusCode == 403) {
                            if (activeRun == run && vault.getGeneration() == run.generation) {
                                apiState = "unauthorized";
                                lastError = "Agente revogado ou sem permissão";
                                vault.bumpGenerationAndClearCredentials();
                                finishRunIfCurrent(run, "revoked");
                            }
                            break;
                        }
                        if (activeRun == run) {
                            apiState = "offline";
                            lastError = e.getMessage();
                        }
                    }
                }

                if (activeRun == run) workerState = "running";
                PrintWorkerCore.CycleResult result = core.runOnce(selectedPrinterId, agentId, contextKey);

                if (activeRun != run || run.cancelled.get() || vault.getGeneration() != run.generation) {
                    break;
                }

                if (result.lastError != null) {
                    if ("CONTEXT_INVALIDATED".equals(result.lastError)) {
                        finishRunIfCurrent(run, "stopped");
                        break;
                    }
                    lastError = result.lastError;
                    if (api.lastStatusCode == 401 || api.lastStatusCode == 403) {
                        apiState = "unauthorized";
                        vault.bumpGenerationAndClearCredentials();
                        finishRunIfCurrent(run, "revoked");
                        break;
                    }
                    workerState = "backoff";
                    printerState = "error";
                    backoffMs = Math.min(30000L, backoffMs * 2L);
                    updateNotificationIfCurrent(run, "Reconectando: " + selectedPrinterName);
                } else {
                    lastError = null;
                    apiState = "online";
                    printerState = run.transport.isConnected() ? "connected" : "idle";
                    lastCommunicationAt = Instant.now().toString();
                    backoffMs = 3000L;
                    updateNotificationIfCurrent(
                        run,
                        selectedPrinterName.isEmpty() ? "Aguardando pedidos" : "Pronta: " + selectedPrinterName
                    );
                }

                long sleepMs = result.processedJob && result.lastError == null ? 300L : backoffMs;
                synchronized (run.wakeLock) {
                    if (!run.wakeRequested && !run.cancelled.get() && vault.getGeneration() == run.generation) {
                        try {
                            run.wakeLock.wait(sleepMs);
                        } catch (InterruptedException ignored) {
                        }
                    }
                    run.wakeRequested = false;
                }
            }
        } finally {
            run.transport.shutdown();
        }
    }

    @Override
    public void onDestroy() {
        synchronized (STATE_LOCK) {
            if (activeRun != null) {
                activeRun.cancel();
            }
            running = false;
            if (activeInstance == this) {
                activeInstance = null;
            }
        }
        startCoordinator.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private final class HttpPrintApi implements PrintWorkerCore.ApiClient {
        private String baseUrl = "";
        private String token = "";
        volatile int lastStatusCode = 0;

        void configure(String baseUrl, String token) {
            this.baseUrl = baseUrl.replaceAll("/+$", "");
            this.token = token;
        }

        private JSONObject request(String method, String path, JSONObject body) throws PrintWorkerCore.ApiException {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(baseUrl + path);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod(method);
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(12000);
                conn.setUseCaches(false);
                conn.setRequestProperty("Authorization", "Bearer " + token);
                conn.setRequestProperty("Accept", "application/json");
                if (body != null) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                    }
                }
                int code = conn.getResponseCode();
                lastStatusCode = code;
                InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
                String respText = "";
                if (is != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                        StringBuilder sb = new StringBuilder();
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                        respText = sb.toString();
                    }
                }
                if (code >= 200 && code < 300) {
                    return respText.isEmpty() ? new JSONObject() : new JSONObject(respText);
                }
                boolean transientErr = code >= 500 || code == 429;
                throw new PrintWorkerCore.ApiException(code, "HTTP " + code, transientErr);
            } catch (PrintWorkerCore.ApiException e) {
                throw e;
            } catch (Exception e) {
                lastStatusCode = 0;
                throw new PrintWorkerCore.ApiException(0, "Falha de rede: " + e.getMessage(), true);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        void heartbeat(JSONArray detected) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("platform", "android");
                body.put("agentVersion", "0.1.0");
                body.put("printersDetected", detected);
            } catch (Exception ignored) {
            }
            request("POST", "/api/print-agent/heartbeat", body);
        }

        @Override
        public JSONObject claimOne(String destination) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("limit", 1);
                body.put("leaseSeconds", 60);
                body.put("platform", "android");
                if (destination != null && !destination.isEmpty()) body.put("destination", destination);
            } catch (Exception ignored) {
            }
            return request("POST", "/api/print-agent/jobs/claim", body);
        }

        @Override
        public JSONObject authorizeDispatch(String jobId, String leaseToken, int attemptNumber, String printerId, String payloadSha256) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("leaseToken", leaseToken);
                body.put("attemptNumber", attemptNumber);
                body.put("printerId", printerId);
                body.put("payloadSha256", payloadSha256);
            } catch (Exception ignored) {
            }
            return request("POST", "/api/print-agent/jobs/" + jobId + "/authorize-dispatch", body);
        }

        @Override
        public JSONObject renewLease(String jobId, String leaseToken, int leaseSeconds) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("leaseToken", leaseToken);
                body.put("leaseSeconds", leaseSeconds);
            } catch (Exception ignored) {
            }
            return request("POST", "/api/print-agent/jobs/" + jobId + "/renew", body);
        }

        @Override
        public void complete(String jobId, String leaseToken, String deliveryConfirmation) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("leaseToken", leaseToken);
                body.put("deliveryConfirmation", deliveryConfirmation);
            } catch (Exception ignored) {
            }
            request("POST", "/api/print-agent/jobs/" + jobId + "/complete", body);
        }

        @Override
        public void reconcile(String jobId, int attemptNumber, String leaseToken, String deliveryConfirmation) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("attemptNumber", attemptNumber);
                body.put("leaseToken", leaseToken);
                body.put("deliveryConfirmation", deliveryConfirmation);
            } catch (Exception ignored) {
            }
            request("POST", "/api/print-agent/jobs/" + jobId + "/reconcile", body);
        }

        @Override
        public void fail(String jobId, String leaseToken, String errorCode, String errorMessage) throws PrintWorkerCore.ApiException {
            JSONObject body = new JSONObject();
            try {
                body.put("leaseToken", leaseToken);
                body.put("errorCode", errorCode);
                body.put("errorMessage", errorMessage);
                body.put("retryDelaySeconds", 15);
            } catch (Exception ignored) {
            }
            request("POST", "/api/print-agent/jobs/" + jobId + "/fail", body);
        }
    }
}

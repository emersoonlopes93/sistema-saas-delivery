package com.pedehub.entregador;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class DriverLocationForegroundService extends Service implements LocationListener {
    static final String ACTION_START = "com.pedehub.entregador.ACTION_START_LOCATION";
    static final String ACTION_STOP = "com.pedehub.entregador.ACTION_STOP_LOCATION";
    private static final String CHANNEL_ID = "pedehub_driver_location";
    private static final int NOTIFICATION_ID = 4201;

    static final DriverLocationCoordinator COORDINATOR = new DriverLocationCoordinator();
    static volatile String lastError = null;
    static volatile String lastSentAtIso = null;

    private LocationManager locationManager;
    private volatile String authBase, authStorageKey, authPublishableKey;
    private final java.util.concurrent.atomic.AtomicBoolean inFlight = new java.util.concurrent.atomic.AtomicBoolean(false);
    static volatile String notificationRevokedSession = null;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            boolean revokeConsent = intent != null && intent.getBooleanExtra("revokeConsent", false);
            DriverLocationCoordinator.Context activeCtx = COORDINATOR.getActiveContext();
            if(activeCtx != null && intent != null && intent.getBooleanExtra("notificationStop", false)) notificationRevokedSession = activeCtx.sessionId+":"+activeCtx.generation;
            stopCollectionAndSelf();
            if (activeCtx != null && revokeConsent) {
                // Thread dedicada não é interrompida pelo executor.shutdownNow() em onDestroy().
                new Thread(() -> postStopLocation(activeCtx, true), "pedehub-driver-loc-stop").start();
            }
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(intent.getAction())) {
            stopCollectionAndSelf();
            return START_NOT_STICKY;
        }

        String rawOrderId = intent.getStringExtra("orderId");
        String orderId = (rawOrderId != null && !rawOrderId.trim().isEmpty()) ? rawOrderId.trim() : null;
        int assignmentVersion = orderId != null ? intent.getIntExtra("assignmentVersion", 0) : 0;

        DriverLocationCoordinator.Context ctx = new DriverLocationCoordinator.Context(
                intent.getStringExtra("apiUrl"),
                intent.getStringExtra("accessToken"),
                intent.getStringExtra("tenantId"),
                intent.getStringExtra("storeId"),
                intent.getStringExtra("sessionId"),
                intent.getLongExtra("generation", 0L),
                orderId,
                assignmentVersion,
                intent.getIntExtra("intervalSeconds", 20)
        );

        // Sempre promove para foreground imediatamente quando iniciado por startForegroundService()
        // para eliminar ForegroundServiceDidNotStartInTimeException no Android 8+ / 14+.
        if (!promoteToForeground(ctx.hasOrder())) {
            lastError = "Não foi possível ativar notificação de localização em segundo plano.";
            stopCollectionAndSelf();
            return START_NOT_STICKY;
        }

        if ((ctx.sessionId+":"+ctx.generation).equals(notificationRevokedSession) || !COORDINATOR.start(ctx)) {
            lastError = "Contexto inválido para coleta.";
            stopCollectionAndSelf();
            return START_NOT_STICKY;
        }

        if (!hasLocationPermission()) {
            lastError = "Permissão de localização ausente.";
            stopCollectionAndSelf();
            return START_NOT_STICKY;
        }

        authBase = intent.getStringExtra("authBase");
        authStorageKey = intent.getStringExtra("authStorageKey");
        authPublishableKey = intent.getStringExtra("authPublishableKey");
        startLocationUpdates(ctx.intervalSeconds);
        return START_NOT_STICKY;
    }

    private boolean promoteToForeground(boolean hasOrder) {
        try {
            createNotificationChannel();
            Notification notification = buildNotification(hasOrder);
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void startLocationUpdates(int intervalSeconds) {
        try {
            locationManager = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (locationManager == null) {
                lastError = "GPS indisponível no aparelho.";
                stopCollectionAndSelf();
                return;
            }
            locationManager.removeUpdates(this);
            long minTimeMs = Math.max(10_000L, intervalSeconds * 1000L);
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED && locationManager.getAllProviders().contains(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, minTimeMs, 0f, this, Looper.getMainLooper());
            }
            if (locationManager.getAllProviders().contains(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, minTimeMs, 0f, this, Looper.getMainLooper());
            }
            lastError = null;
        } catch (SecurityException se) {
            lastError = "Permissão de localização revogada.";
            stopCollectionAndSelf();
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        if (location == null) return;
        long nowMs = System.currentTimeMillis();
        long capturedMs = location.getTime();
        if (capturedMs <= 0L || capturedMs < nowMs - 90000L || capturedMs > nowMs + 30000L) return;
        float acc = location.hasAccuracy() ? location.getAccuracy() : 25f;
        DriverLocationCoordinator.DispatchDecision eval =
                COORDINATOR.evaluateSample(location.getLatitude(), location.getLongitude(), acc, capturedMs, nowMs);
        if (eval == DriverLocationCoordinator.DispatchDecision.SKIP_NOT_RUNNING) {
            stopCollectionAndSelf();
            return;
        }
        if (eval != DriverLocationCoordinator.DispatchDecision.SEND) {
            return;
        }
        DriverLocationCoordinator.Context ctx = COORDINATOR.getActiveContext();
        if (ctx == null) {
            stopCollectionAndSelf();
            return;
        }
        if (!inFlight.compareAndSet(false, true)) return;
        COORDINATOR.markSent(capturedMs, nowMs);
        double lat = location.getLatitude();
        double lng = location.getLongitude();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        PowerManager.WakeLock wake = pm == null ? null : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PedeHub:DriverLocationSend");
        if (wake != null) wake.acquire(35000L);
        try {
            executor.execute(() -> {
                try { postLocation(ctx, lat, lng, acc, capturedMs); }
                finally { inFlight.set(false); if (wake != null && wake.isHeld()) wake.release(); }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            inFlight.set(false);
            if (wake != null && wake.isHeld()) wake.release();
        }
    }

    private void postLocation(
            DriverLocationCoordinator.Context ctx,
            double lat,
            double lng,
            float acc,
            long capturedMs) {
        HttpURLConnection conn = null;
        try {
            if (COORDINATOR.getActiveContext() != ctx) return;
            // Native refresh is serialized with the auth-js storage lock and never extends a revoked backend session.
            String token = DriverNativeSession.token(this, ctx.accessToken, authStorageKey, authBase, authPublishableKey);
            if (COORDINATOR.getActiveContext() != ctx) return;
            URL url = new URL(ctx.apiUrl + "/driver-app/location");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setInstanceFollowRedirects(false);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("x-pedehub-client", "driver-mobile");
            conn.setRequestProperty("x-tenant-id", ctx.tenantId);
            conn.setRequestProperty("x-store-id", ctx.storeId);

            SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            iso.setTimeZone(TimeZone.getTimeZone("UTC"));
            String capturedIso = iso.format(new Date(capturedMs));

            JSONObject body = new JSONObject();
            body.put("sessionId", ctx.sessionId);
            body.put("generation", ctx.generation);
            if (ctx.hasOrder()) {
                body.put("orderId", ctx.orderId);
                body.put("assignmentVersion", ctx.assignmentVersion);
            }
            body.put("latitude", lat);
            body.put("longitude", lng);
            body.put("accuracyM", acc);
            body.put("capturedAt", capturedIso);

            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                lastSentAtIso = capturedIso;
                lastError = null;
                return;
            }
            if (COORDINATOR.getActiveContext() != ctx) return;
            boolean shouldStop = COORDINATOR.handleHttpResponse(code, code == 409);
            if (shouldStop) {
                lastError = "Coleta encerrada pelo servidor (" + code + ").";
                stopCollectionAndSelf();
            } else {
                lastError = "Envio adiado (" + code + ").";
            }
        } catch (DriverNativeSession.Ended e) {
            if (COORDINATOR.getActiveContext() == ctx) {
                lastError = "Sessão encerrada. Entre novamente.";
                stopCollectionAndSelf();
            }
        } catch (Exception e) {
            // Sem rede: não enfileira pontos antigos; aguarda próximo ciclo.
            lastError = "Sem conexão para enviar posição.";
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void postStopLocation(DriverLocationCoordinator.Context ctx, boolean revokeConsent) {
        HttpURLConnection conn = null;
        try {
            String token = DriverNativeSession.token(this, ctx.accessToken, authStorageKey, authBase, authPublishableKey);
            URL url = new URL(ctx.apiUrl + "/driver-app/location/stop");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3000);
            conn.setInstanceFollowRedirects(false);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("x-pedehub-client", "driver-mobile");
            conn.setRequestProperty("x-tenant-id", ctx.tenantId);
            conn.setRequestProperty("x-store-id", ctx.storeId);
            JSONObject body = new JSONObject();
            body.put("sessionId", ctx.sessionId);
            body.put("generation", ctx.generation);
            body.put("revokeConsent", revokeConsent);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            conn.getResponseCode();
        } catch (Exception ignored) {
            // Desconectado: interrupção local já foi imediata e TTL servidor (120s) protege.
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void stopCollectionAndSelf() {
        COORDINATOR.stop();
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
            }
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        COORDINATOR.stop();
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
            }
        }
        executor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderDisabled(String provider) {
        lastError = "GPS desativado no aparelho.";
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Localização em rota",
                    NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Compartilhamento de localização autorizado durante a entrega.");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(boolean hasOrder) {
        Intent openIntent = new Intent(this, MainActivity.class);
        PendingIntent openPending = PendingIntent.getActivity(
                this, 0, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stopIntent = new Intent(this, DriverLocationForegroundService.class);
        stopIntent.setAction(ACTION_STOP);
        stopIntent.putExtra("revokeConsent", true);
        stopIntent.putExtra("notificationStop", true);
        PendingIntent stopPending = PendingIntent.getService(
                this, 1, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String statusText = hasOrder
                ? "Localização ativa na entrega atual"
                : "Online — localização ativa para despacho";

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("PedeHub Entregador")
                .setContentText(statusText)
                .setOngoing(true)
                .setContentIntent(openPending)
                .addAction(0, "Desligar localização", stopPending)
                .build();
    }
}

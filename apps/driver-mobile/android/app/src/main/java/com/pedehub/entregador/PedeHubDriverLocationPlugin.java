package com.pedehub.entregador;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "PedeHubDriverLocation",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            },
            alias = "location"
        ),
        @Permission(
            strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION },
            alias = "backgroundLocation"
        ),
        @Permission(
            strings = { Manifest.permission.POST_NOTIFICATIONS },
            alias = "notifications"
        )
    }
)
public class PedeHubDriverLocationPlugin extends Plugin {

    private static long getLongCompat(PluginCall call, String key, long fallback) {
        if (call == null || call.getData() == null) return fallback;
        Object raw = call.getData().opt(key);
        if (raw instanceof Number) {
            return ((Number) raw).longValue();
        }
        if (raw instanceof String) {
            try {
                return Long.parseLong(((String) raw).trim());
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }

    private static int getIntCompat(PluginCall call, String key, int fallback) {
        if (call == null || call.getData() == null) return fallback;
        Object raw = call.getData().opt(key);
        if (raw instanceof Number) {
            return ((Number) raw).intValue();
        }
        if (raw instanceof String) {
            try {
                return Integer.parseInt(((String) raw).trim());
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }

    @PluginMethod
    public void getPermissionState(PluginCall call) {
        boolean fine = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean background = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                ? (fine || coarse)
                : ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                        == PackageManager.PERMISSION_GRANTED;
        boolean notif = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
                getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        JSObject ret = new JSObject();
        ret.put("fine", fine);
        ret.put("coarse", coarse);
        ret.put("background", background);
        ret.put("notifications", notif);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestLocationPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            getPermissionState(call);
            return;
        }
        requestPermissionForAlias("location", call, "onLocationPermResult");
    }

    @PluginMethod
    public void requestBackgroundLocationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            getPermissionState(call);
            return;
        }
        boolean hasForeground = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        if (!hasForeground) {
            getPermissionState(call);
            return;
        }
        boolean hasBg = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        if (hasBg) {
            getPermissionState(call);
            return;
        }
        requestPermissionForAlias("backgroundLocation", call, "onLocationPermResult");
    }

    @PluginMethod
    public void openAppLocationSettings(PluginCall call) {
        try {
            Intent settings = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.fromParts("package", getContext().getPackageName(), null));
            getActivity().startActivity(settings);
            call.resolve();
        } catch (RuntimeException e) { call.reject("Não foi possível abrir as configurações do aplicativo."); }
    }

    @PermissionCallback
    private void onLocationPermResult(PluginCall call) {
        getPermissionState(call);
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        boolean fine = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) {
            call.reject("Permissão de localização não concedida.");
            return;
        }

        String apiUrl = call.getString("apiUrl");
        String accessToken = call.getString("accessToken");
        String tenantId = call.getString("tenantId");
        String storeId = call.getString("storeId");
        String sessionId = call.getString("sessionId");
        long generation = getLongCompat(call, "generation", 0L);
        String orderId = call.getString("orderId");
        if (orderId != null && orderId.trim().isEmpty()) {
            orderId = null;
        }
        int assignmentVersion = orderId != null ? getIntCompat(call, "assignmentVersion", 0) : 0;
        int intervalSeconds = getIntCompat(call, "intervalSeconds", 20);

        DriverLocationCoordinator.Context previewCtx = new DriverLocationCoordinator.Context(
                apiUrl,
                accessToken,
                tenantId,
                storeId,
                sessionId,
                generation,
                orderId,
                assignmentVersion,
                intervalSeconds
        );
        if ((sessionId+":"+generation).equals(DriverLocationForegroundService.notificationRevokedSession)) {
            call.reject("Localização interrompida pelo entregador.");
            return;
        }
        if (!previewCtx.isValid()) {
            call.reject("Contexto inválido para iniciar rastreamento.");
            return;
        }

        Intent intent = new Intent(getContext(), DriverLocationForegroundService.class);
        intent.setAction(DriverLocationForegroundService.ACTION_START);
        intent.putExtra("apiUrl", apiUrl);
        intent.putExtra("accessToken", accessToken);
        intent.putExtra("authBase", call.getString("authBase"));
        intent.putExtra("authStorageKey", call.getString("authStorageKey"));
        intent.putExtra("authPublishableKey", call.getString("authPublishableKey"));
        intent.putExtra("tenantId", tenantId);
        intent.putExtra("storeId", storeId);
        intent.putExtra("sessionId", sessionId);
        intent.putExtra("generation", generation);
        if (orderId != null) {
            intent.putExtra("orderId", orderId);
        }
        intent.putExtra("assignmentVersion", assignmentVersion);
        intent.putExtra("intervalSeconds", intervalSeconds);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(intent);
            } else {
                getContext().startService(intent);
            }
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (RuntimeException e) {
            DriverLocationForegroundService.lastError = "Não foi possível iniciar o serviço de localização em segundo plano.";
            call.reject("Não foi possível iniciar o serviço de localização: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        boolean revokeConsent = Boolean.TRUE.equals(call.getBoolean("revokeConsent", false));
        Intent intent = new Intent(getContext(), DriverLocationForegroundService.class);
        if (revokeConsent && DriverLocationForegroundService.COORDINATOR.isRunning()) {
            intent.setAction(DriverLocationForegroundService.ACTION_STOP);
            intent.putExtra("revokeConsent", true);
            try {
                getContext().startService(intent);
            } catch (RuntimeException ignored) {
                getContext().stopService(intent);
            }
        } else {
            getContext().stopService(intent);
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void allowTrackingAgain(PluginCall call) {
        String session = call.getString("sessionId");
        long generation = getLongCompat(call, "generation", 0L);
        if ((session+":"+generation).equals(DriverLocationForegroundService.notificationRevokedSession)) {
            DriverLocationForegroundService.notificationRevokedSession = null;
        }
        call.resolve();
    }

    @PluginMethod
    public void getTrackingStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("running", DriverLocationForegroundService.COORDINATOR.isRunning());
        ret.put("lastError", DriverLocationForegroundService.lastError);
        ret.put("notificationRevokedSession", DriverLocationForegroundService.notificationRevokedSession);
        ret.put("lastSentAt", DriverLocationForegroundService.lastSentAtIso);
        call.resolve(ret);
    }
}

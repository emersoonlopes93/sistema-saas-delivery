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
            strings = { Manifest.permission.POST_NOTIFICATIONS },
            alias = "notifications"
        )
    }
)
public class PedeHubDriverLocationPlugin extends Plugin {
    @PluginMethod
    public void getPermissionState(PluginCall call) {
        boolean fine = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean notif = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
                getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        JSObject ret = new JSObject();
        ret.put("fine", fine);
        ret.put("coarse", coarse);
        ret.put("background", fine || coarse);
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

        Intent intent = new Intent(getContext(), DriverLocationForegroundService.class);
        intent.setAction(DriverLocationForegroundService.ACTION_START);
        intent.putExtra("apiUrl", call.getString("apiUrl"));
        intent.putExtra("accessToken", call.getString("accessToken"));
        intent.putExtra("tenantId", call.getString("tenantId"));
        intent.putExtra("storeId", call.getString("storeId"));
        intent.putExtra("sessionId", call.getString("sessionId"));
        intent.putExtra("generation", call.getLong("generation", 0L));
        intent.putExtra("orderId", call.getString("orderId"));
        intent.putExtra("assignmentVersion", call.getInt("assignmentVersion", 0));
        intent.putExtra("intervalSeconds", call.getInt("intervalSeconds", 20));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }
        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        Intent intent = new Intent(getContext(), DriverLocationForegroundService.class);
        intent.setAction(DriverLocationForegroundService.ACTION_STOP);
        getContext().startService(intent);
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getTrackingStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("running", DriverLocationForegroundService.COORDINATOR.isRunning());
        ret.put("lastError", DriverLocationForegroundService.lastError);
        ret.put("lastSentAt", DriverLocationForegroundService.lastSentAtIso);
        call.resolve(ret);
    }
}

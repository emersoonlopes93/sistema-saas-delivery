package com.pedehub.entregador;

import android.Manifest;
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
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(
    name = "PedeHubDriverSecure",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class PedeHubDriverSecurePlugin extends Plugin {
    private static volatile String pendingRoute = null;

    static void setPendingRoute(String route) {
        pendingRoute = route;
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Invalid key");
            return;
        }
        try {
            String value = new SecureVault(getContext()).get(key);
            JSObject ret = new JSObject();
            ret.put("value", value);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Secure read failed", e);
        }
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("Invalid key/value");
            return;
        }
        try {
            new SecureVault(getContext()).put(key, value);
            call.resolve();
        } catch (Exception e) {
            call.reject("Secure write failed", e);
        }
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.resolve();
            return;
        }
        try {
            new SecureVault(getContext()).remove(key);
            call.resolve();
        } catch (Exception e) {
            call.reject("Secure remove failed", e);
        }
    }

    @PluginMethod
    public void getFcmToken(PluginCall call) {
        try {
            if (FirebaseApp.getApps(getContext()).isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("token", (String) null);
                call.resolve(ret);
                return;
            }
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                JSObject ret = new JSObject();
                if (task.isSuccessful()) {
                    ret.put("token", task.getResult());
                } else {
                    ret.put("token", (String) null);
                }
                call.resolve(ret);
            });
        } catch (Throwable ignored) {
            JSObject ret = new JSObject();
            ret.put("token", (String) null);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void ensurePushPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "onPushPermResult");
    }

    @PermissionCallback
    private void onPushPermResult(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingRoute(PluginCall call) {
        String r = pendingRoute;
        pendingRoute = null;
        JSObject ret = new JSObject();
        ret.put("route", r);
        call.resolve(ret);
    }
}

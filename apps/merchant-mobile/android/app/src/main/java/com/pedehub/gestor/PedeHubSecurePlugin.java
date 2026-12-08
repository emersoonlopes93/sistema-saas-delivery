package com.pedehub.gestor;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.os.Build;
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
import org.json.JSONObject;

@CapacitorPlugin(name="PedeHubSecure", permissions={@Permission(alias="notifications",strings={Manifest.permission.POST_NOTIFICATIONS})})
public class PedeHubSecurePlugin extends Plugin {
    static volatile PedeHubSecurePlugin instance;
    static final Object DISPLAY_LOCK = new Object();
    private SecureVault vault;
    @Override public void load() { vault = new SecureVault(getContext()); instance=this; handleTap(getActivity().getIntent()); }
    @Override protected void handleOnDestroy() { if(instance==this) instance=null; }
    @PluginMethod public void get(PluginCall call) {
        try { JSObject result=new JSObject();String value=vault.get(call.getString("key"));result.put("value",value==null?JSONObject.NULL:value);call.resolve(result); }
        catch(Exception e) { call.reject("Secure storage unavailable"); }
    }
    @PluginMethod public void set(PluginCall call) {
        try { String key=call.getString("key"),value=call.getString("value");if(key==null||value==null)throw new IllegalArgumentException();vault.put(key,value);call.resolve(); }
        catch(Exception e) { call.reject("Secure storage write failed"); }
    }
    @PluginMethod public void remove(PluginCall call) { try {vault.remove(call.getString("key"));call.resolve();}catch(Exception e){call.reject("Secure storage delete failed");} }
    @PluginMethod public void clear(PluginCall call) { try {vault.clear();call.resolve();}catch(Exception e){call.reject("Secure storage clear failed");} }
    @PluginMethod public void bind(PluginCall call) {
        synchronized(DISPLAY_LOCK) {
            try {
                JSONObject binding=new JSONObject();binding.put("installationId",call.getString("installationId"));binding.put("generation",call.getInt("generation",0));binding.put("enabled",call.getBoolean("enabled",false));
                vault.put("native_binding",binding.toString());
                ((NotificationManager)getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE)).cancelAll();call.resolve();
            }catch(Exception e){call.reject("Native binding failed");}
        }
    }
    @PluginMethod public void pushEnable(PluginCall call) {
        if(FirebaseApp.getApps(getContext()).isEmpty()) {call.reject("FCM indisponível neste build; configure google-services.json após autorização.");return;}
        if(Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")!=PermissionState.GRANTED){requestPermissionForAlias("notifications",call,"permissionResult");return;}
        token(call);
    }
    @PermissionCallback private void permissionResult(PluginCall call) { if(getPermissionState("notifications")==PermissionState.GRANTED)token(call);else call.reject("Permissão de notificações negada."); }
    @PluginMethod public void pushRefresh(PluginCall call) {
        if(FirebaseApp.getApps(getContext()).isEmpty() || Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")!=PermissionState.GRANTED){call.reject("FCM unavailable or permission revoked");return;}
        token(call);
    }
    private void token(PluginCall call) {
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task->{if(task.isSuccessful()){JSObject result=new JSObject();result.put("token",task.getResult());call.resolve(result);}else call.reject("FCM token unavailable");});
    }
    @PluginMethod public void pushDisable(PluginCall call) {
        if(FirebaseApp.getApps(getContext()).isEmpty()){call.resolve();return;}
        FirebaseMessaging.getInstance().setAutoInitEnabled(false);
        FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener(task->call.resolve());
    }
    void emit(String eventId,String generation,String installation,boolean tapped) {
        JSObject data=new JSObject();data.put("eventId",eventId);data.put("generation",generation);data.put("installationId",installation);data.put("tapped",tapped);notifyListeners("pushEvent",data,true);
    }
    void notifyTokenRotated() { notifyListeners("pushTokenRotated",new JSObject(),true); }
    @Override protected void handleOnNewIntent(Intent intent) { super.handleOnNewIntent(intent);handleTap(intent); }
    private void handleTap(Intent intent) { if(intent!=null&&intent.hasExtra("eventId")){emit(intent.getStringExtra("eventId"),intent.getStringExtra("generation"),intent.getStringExtra("installationId"),true);intent.removeExtra("eventId");} }
}

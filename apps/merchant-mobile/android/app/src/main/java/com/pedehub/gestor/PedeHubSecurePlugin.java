package com.pedehub.gestor;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.media.MediaPlayer;
import android.speech.tts.TextToSpeech;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.Locale;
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
    static volatile boolean displayBlocked;
    private int bindingRevision;
    private SecureVault vault;
    private MediaPlayer alertPlayer;
    private TextToSpeech speech;
    private boolean speechReady;
    static volatile boolean foregroundAlertsReady;
    private void stopOperationalAudio() {
        if(alertPlayer!=null){alertPlayer.release();alertPlayer=null;}
        if(speech!=null)speech.stop();
    }
    private void speakAlert(String phrase, float volume, boolean preview) {
        if(!speechReady || phrase.isEmpty() || speech==null || !MainActivity.resumed || (!preview && !foregroundAlertsReady))return;
        android.os.Bundle params=new android.os.Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME,volume);
        speech.speak(phrase,TextToSpeech.QUEUE_ADD,params,java.util.UUID.randomUUID().toString());
    }
    private static float volume(Double value) {return value==null?0.8f:(float)Math.max(0,Math.min(1,value));}
    private static int voiceRawResForEvent(String eventType) {
        if ("order.created".equals(eventType)) return R.raw.merchant_audio_new_order;
        if ("order.acceptance_delayed".equals(eventType)) return R.raw.merchant_audio_new_order_need_confirm;
        if ("courier.arrived_at_store".equals(eventType)) return R.raw.merchant_audio_courier_arrived_online_payment;
        return 0;
    }
    private void playVoiceAfterTone(int voiceRawRes, String phrase, float voiceVolume, boolean preview, int revision) {
        if (revision != bindingRevision || !MainActivity.resumed || (!preview && !foregroundAlertsReady)) return;
        if (voiceRawRes != 0) {
            if (alertPlayer != null) { alertPlayer.release(); alertPlayer = null; }
            alertPlayer = MediaPlayer.create(getContext(), voiceRawRes);
            if (alertPlayer != null) {
                alertPlayer.setVolume(voiceVolume, voiceVolume);
                alertPlayer.setOnCompletionListener(player -> {
                    if (alertPlayer == player) { player.release(); alertPlayer = null; }
                });
                alertPlayer.start();
                return;
            }
        }
        speakAlert(phrase, voiceVolume, preview);
    }
    @PluginMethod public void playOperationalAlert(PluginCall call) {
        getActivity().runOnUiThread(()->{
            synchronized(DISPLAY_LOCK){
                try {
                    JSONObject binding=new JSONObject(vault.get("alert_binding"));
                    boolean preview=call.getBoolean("preview",false);
                    if((!preview && (displayBlocked || !binding.optBoolean("foregroundEnabled"))) || !MainActivity.resumed
                       || call.getInt("revision",-1)!=bindingRevision || !binding.optString("contextKey").equals(call.getString("contextKey"))) {if(preview)call.reject("Alert context unavailable");else call.resolve();return;}
                    String phrase=call.getString("phrase","");
                    if(phrase.length()>160){call.reject("Invalid alert");return;}
                    String eventType=call.getString("eventType","");
                    if(preview && !phrase.isEmpty() && eventType.isEmpty()) eventType="order.created";
                    int voiceRawRes=phrase.isEmpty()?0:voiceRawResForEvent(eventType);
                    if(preview && !phrase.isEmpty() && voiceRawRes==0 && !speechReady){call.reject("Voice unavailable");return;}
                    final int revision=bindingRevision;
                    float voiceVolume=volume(call.getDouble("voiceVolume"));
                    if(call.getBoolean("sound",false)) {
                        if(alertPlayer!=null){alertPlayer.release();alertPlayer=null;}
                        alertPlayer=MediaPlayer.create(getContext(),R.raw.new_order);
                        if(alertPlayer!=null){
                            float soundVolume=volume(call.getDouble("soundVolume"));alertPlayer.setVolume(soundVolume,soundVolume);
                            alertPlayer.setOnCompletionListener(player->{if(alertPlayer==player){player.release();alertPlayer=null;playVoiceAfterTone(voiceRawRes,phrase,voiceVolume,preview,revision);}});
                            alertPlayer.start();
                        } else playVoiceAfterTone(voiceRawRes,phrase,voiceVolume,preview,revision);
                    } else playVoiceAfterTone(voiceRawRes,phrase,voiceVolume,preview,revision);
                    call.resolve();
                }catch(Exception ignored){call.reject("Operational audio unavailable");}
            }
        });
    }
    @Override public void load() { vault = new SecureVault(getContext()); instance=this; foregroundAlertsReady=false;
        speech=new TextToSpeech(getContext(),status->{if(status==TextToSpeech.SUCCESS && speech!=null){speechReady=speech.setLanguage(new Locale("pt","BR"))>=TextToSpeech.LANG_AVAILABLE;}});
        handleTap(getActivity().getIntent()); }
    @Override protected void handleOnPause(){stopOperationalAudio();}
    @Override protected void handleOnDestroy() { if(instance==this){instance=null;foregroundAlertsReady=false;}stopOperationalAudio();if(speech!=null){speech.shutdown();speech=null;} }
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
    @PluginMethod public void configureAlerts(PluginCall call) {
        synchronized(DISPLAY_LOCK) {
            try {
                int revision=call.getInt("revision",0);if(revision<bindingRevision){call.resolve();return;}bindingRevision=revision;
                boolean enabled=call.getBoolean("enabled",false);
                if(!enabled) displayBlocked=true;
                String context=call.getString("contextKey","");
                String previous=vault.get("alert_binding");
                boolean foregroundEnabled=enabled && call.getBoolean("foregroundEnabled",false);
                JSONObject next=new JSONObject().put("contextKey",context).put("enabled",enabled).put("foregroundEnabled",foregroundEnabled);
                vault.put("alert_binding",next.toString());
                if(previous==null || !new JSONObject(previous).optString("contextKey").equals(context) || !enabled)
                    { PedeHubMessagingService.cancelPendingVoice(); cancelOrderNotificationsOnly(); getActivity().runOnUiThread(this::stopOperationalAudio); }
                foregroundAlertsReady=foregroundEnabled;displayBlocked=!enabled;call.resolve();
            }catch(Exception e){displayBlocked=true;foregroundAlertsReady=false;call.reject("Alert binding unavailable");}
        }
    }
    @PluginMethod public void claimEvent(PluginCall call) {
        synchronized(DISPLAY_LOCK) {try {
            boolean claimed=claim(vault,call.getString("contextKey"),call.getString("eventId"));
            JSObject result=new JSObject();result.put("claimed",claimed);call.resolve(result);
        }catch(Exception e){call.reject("Alert storage unavailable");}}
    }
    static boolean claim(SecureVault vault,String context,String event) throws Exception {
        if(displayBlocked || context==null || event==null)return false;
        String raw=vault.get("alert_binding");if(raw==null)return false;
        JSONObject binding=new JSONObject(raw);
        if(!binding.optBoolean("enabled")||!context.equals(binding.optString("contextKey")))return false;
        String identity=context+":"+event,seenRaw=vault.get("native_seen");
        org.json.JSONArray seen=seenRaw==null?new org.json.JSONArray():new org.json.JSONArray(seenRaw);
        for(int n=0;n<seen.length();n++)if(identity.equals(seen.getString(n)))return false;
        org.json.JSONArray next=new org.json.JSONArray();for(int n=Math.max(0,seen.length()-255);n<seen.length();n++)next.put(seen.getString(n));
        next.put(identity);vault.put("native_seen",next.toString());return true;
    }
    static void releaseClaim(SecureVault vault,String context,String event) throws Exception {
        String identity=context+":"+event,raw=vault.get("native_seen");
        if(raw==null)return;
        org.json.JSONArray seen=new org.json.JSONArray(raw),next=new org.json.JSONArray();
        for(int n=0;n<seen.length();n++)if(!identity.equals(seen.getString(n)))next.put(seen.getString(n));
        vault.put("native_seen",next.toString());
    }
    @SuppressWarnings("deprecation")
    @PluginMethod public void theme(PluginCall call) {
        boolean dark=call.getBoolean("dark",false);
        getActivity().runOnUiThread(()-> {
            android.view.Window window=getActivity().getWindow();
            int color=android.graphics.Color.parseColor(dark?"#192532":"#FFFFFF");
            window.setStatusBarColor(color);window.setNavigationBarColor(color);
            androidx.core.view.WindowInsetsControllerCompat controller=new androidx.core.view.WindowInsetsControllerCompat(window,window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);controller.setAppearanceLightNavigationBars(!dark);call.resolve();
        });
    }
    @PluginMethod public void bind(PluginCall call) {
        synchronized(DISPLAY_LOCK) {
            try {
                int revision=call.getInt("revision",0);
                if(revision<bindingRevision){
                    JSObject skipped=new JSObject();
                    skipped.put("bound",false);
                    skipped.put("reason","stale_revision");
                    call.resolve(skipped);
                    return;
                }
                bindingRevision=revision;
                String installationId=call.getString("installationId","");
                int generation=call.getInt("generation",0);
                boolean enabled=call.getBoolean("enabled",false);
                JSONObject binding=new JSONObject();
                binding.put("installationId",installationId);
                binding.put("generation",generation);
                binding.put("enabled",enabled);
                String previous=vault.get("native_binding");
                vault.put("native_binding",binding.toString());
                JSONObject old=previous==null?new JSONObject():new JSONObject(previous);
                if(!old.optString("installationId").equals(binding.optString("installationId")) || old.optLong("generation")!=binding.optLong("generation") || old.optBoolean("enabled")!=binding.optBoolean("enabled"))
                    { PedeHubMessagingService.cancelPendingVoice(); cancelOrderNotificationsOnly(); }
                JSObject ok=new JSObject();
                ok.put("bound",enabled);
                ok.put("installationId",installationId);
                ok.put("generation",generation);
                call.resolve(ok);
            }catch(Exception e){call.reject("Native binding failed");}
        }
    }
    @PluginMethod public void getNotificationStatus(PluginCall call) {
        try {
            boolean fcmAvailable = !FirebaseApp.getApps(getContext()).isEmpty();
            boolean osEnabled = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
            String permission = "granted";
            if (!fcmAvailable) {
                permission = "unsupported";
            } else if (Build.VERSION.SDK_INT >= 33) {
                PermissionState state = getPermissionState("notifications");
                if (state == PermissionState.GRANTED && osEnabled) {
                    permission = "granted";
                } else if (state == PermissionState.GRANTED && !osEnabled) {
                    permission = "blocked";
                } else {
                    boolean requestedOnce = "1".equals(vault.get("notifications_requested_once"));
                    boolean showRationale = getActivity() != null && ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.POST_NOTIFICATIONS);
                    if (!requestedOnce) {
                        permission = "prompt";
                    } else if (showRationale) {
                        permission = "denied";
                    } else {
                        permission = "blocked";
                    }
                }
            } else if (!osEnabled) {
                permission = "blocked";
            }
            JSObject result = new JSObject();
            result.put("supported", fcmAvailable);
            result.put("permission", permission);
            result.put("osEnabled", osEnabled);
            result.put("fcmAvailable", fcmAvailable);
            synchronized (DISPLAY_LOCK) {
                boolean bound = false;
                String boundInstallationId = "";
                long boundGeneration = 0;
                boolean alertEnabled = false;
                String alertContextKey = "";
                try {
                    String bRaw = vault.get("native_binding");
                    if (bRaw != null) {
                        JSONObject b = new JSONObject(bRaw);
                        bound = b.optBoolean("enabled");
                        boundInstallationId = b.optString("installationId", "");
                        boundGeneration = b.optLong("generation", 0);
                    }
                    String aRaw = vault.get("alert_binding");
                    if (aRaw != null) {
                        JSONObject a = new JSONObject(aRaw);
                        alertEnabled = a.optBoolean("enabled");
                        alertContextKey = a.optString("contextKey", "");
                    }
                } catch (Exception ignored) { /* fail closed */ }
                result.put("bound", bound);
                result.put("boundInstallationId", boundInstallationId);
                result.put("boundGeneration", boundGeneration);
                result.put("alertEnabled", alertEnabled);
                result.put("alertContextKey", alertContextKey);
            }
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Não foi possível verificar o status das notificações.");
        }
    }
    @PluginMethod public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.fromParts("package", getContext().getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.fromParts("package", getContext().getPackageName(), null))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                call.resolve();
            } catch (Exception ex) {
                call.reject("Não foi possível abrir as configurações do aparelho.");
            }
        }
    }
    @PluginMethod public void pushEnable(PluginCall call) {
        if(FirebaseApp.getApps(getContext()).isEmpty()) {call.reject("FCM indisponível neste build; configure google-services.json após autorização.");return;}
        if(Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")!=PermissionState.GRANTED){
            try { vault.put("notifications_requested_once", "1"); } catch (Exception ignored) {}
            requestPermissionForAlias("notifications",call,"permissionResult");
            return;
        }
        if(!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()){
            call.reject("Notificações bloqueadas nas configurações do Android.");
            return;
        }
        token(call);
    }
    @PermissionCallback private void permissionResult(PluginCall call) {
        if(getPermissionState("notifications")==PermissionState.GRANTED && NotificationManagerCompat.from(getContext()).areNotificationsEnabled()){
            token(call);
        } else {
            boolean showRationale = getActivity() != null && ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.POST_NOTIFICATIONS);
            call.reject(showRationale ? "Permissão de notificações negada." : "Notificações bloqueadas nas configurações do Android.");
        }
    }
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
    private void cancelOrderNotificationsOnly() {
        NotificationManager manager=(NotificationManager)getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
        if(manager==null)return;
        for(android.service.notification.StatusBarNotification sbn : manager.getActiveNotifications()){
            if(sbn.getId()!=PrintForegroundService.NOTIFICATION_ID){
                manager.cancel(sbn.getTag(), sbn.getId());
            }
        }
    }
    void emit(String eventId,String generation,String installation,boolean tapped) {
        JSObject data=new JSObject();data.put("eventId",eventId);data.put("generation",generation);data.put("installationId",installation);data.put("tapped",tapped);notifyListeners("pushEvent",data,true);
    }
    void notifyTokenRotated() { notifyListeners("pushTokenRotated",new JSObject(),true); }
    @Override protected void handleOnNewIntent(Intent intent) { super.handleOnNewIntent(intent);handleTap(intent); }
    private void handleTap(Intent intent) { if(intent!=null&&intent.hasExtra("eventId")){emit(intent.getStringExtra("eventId"),intent.getStringExtra("generation"),intent.getStringExtra("installationId"),true);intent.removeExtra("eventId");} }
}

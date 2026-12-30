package com.pedehub.gestor;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.media.MediaPlayer;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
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
    private static final long FOREGROUND_TONE_MAX_MS = 5_000L;
    private static final long FOREGROUND_VOICE_WATCHDOG_MS = 12_000L;
    private static final Handler FOREGROUND_HANDLER = new Handler(Looper.getMainLooper());
    private static final BackgroundVoiceQueue<ForegroundAlertRequest> FOREGROUND_ALERT_QUEUE =
        new BackgroundVoiceQueue<>();
    private String pausedReleasedContextKey = "";
    private final java.util.Set<String> pausedReleasedEventIds = new java.util.LinkedHashSet<>();

    private static final class ForegroundAlertRequest {
        final String contextKey;
        final String eventId;
        final String eventType;
        final boolean sound;
        final float soundVolume;
        final String phrase;
        final int voiceRawRes;
        final float voiceVolume;
        final boolean preview;
        final int revision;

        ForegroundAlertRequest(
            String contextKey,
            String eventId,
            String eventType,
            boolean sound,
            float soundVolume,
            String phrase,
            int voiceRawRes,
            float voiceVolume,
            boolean preview,
            int revision
        ) {
            this.contextKey = contextKey;
            this.eventId = eventId;
            this.eventType = eventType;
            this.sound = sound;
            this.soundVolume = soundVolume;
            this.phrase = phrase;
            this.voiceRawRes = voiceRawRes;
            this.voiceVolume = voiceVolume;
            this.preview = preview;
            this.revision = revision;
        }
    }

    private void stopOperationalAudio() {
        stopOperationalAudio(false);
    }

    private void stopOperationalAudio(boolean releaseUnplayedPendingClaims) {
        java.util.List<String> unplayed = FOREGROUND_ALERT_QUEUE.cancelAllAndCollectPending();
        synchronized (DISPLAY_LOCK) {
            if (releaseUnplayedPendingClaims && vault != null) {
                try {
                    String alertRaw = vault.get("alert_binding");
                    String ctx = alertRaw != null ? new JSONObject(alertRaw).optString("contextKey", "") : "";
                    if (!ctx.isEmpty()) {
                        if (!ctx.equals(pausedReleasedContextKey)) {
                            pausedReleasedEventIds.clear();
                            pausedReleasedContextKey = ctx;
                        }
                        for (String pendingId : unplayed) {
                            if (pendingId != null && !pendingId.isEmpty() && !pendingId.startsWith("preview:")) {
                                releaseClaim(vault, ctx, pendingId);
                                pausedReleasedEventIds.add(pendingId);
                            }
                        }
                    }
                } catch (Exception ignored) {}
            } else {
                pausedReleasedEventIds.clear();
                pausedReleasedContextKey = "";
            }
        }
        if (alertPlayer != null) {
            try { alertPlayer.release(); } catch (Exception ignored) {}
            alertPlayer = null;
        }
        if (speech != null) {
            try { speech.setOnUtteranceProgressListener(null); speech.stop(); } catch (Exception ignored) {}
        }
    }

    private static float volume(Double value) {return value==null?0.8f:(float)Math.max(0,Math.min(1,value));}

    private static int toneRawResForEvent(String eventType) {
        return PedeHubMessagingService.toneRawResForEvent(eventType);
    }

    private static int voiceRawResForEvent(String eventType) {
        if ("order.created".equals(eventType)) return R.raw.merchant_audio_new_order;
        if ("order.acceptance_delayed".equals(eventType)) return R.raw.merchant_audio_new_order_need_confirm;
        if ("courier.arrived_at_store".equals(eventType)) return R.raw.merchant_audio_courier_arrived_online_payment;
        return 0;
    }

    private void finishForegroundEntry(BackgroundVoiceQueue.Entry<ForegroundAlertRequest> entry) {
        BackgroundVoiceQueue.Entry<ForegroundAlertRequest> next = FOREGROUND_ALERT_QUEUE.completeAndNext(entry.eventId, entry.contextEpoch);
        if (next != null) startForegroundEntry(next);
    }

    private void startForegroundEntry(BackgroundVoiceQueue.Entry<ForegroundAlertRequest> entry) {
        ForegroundAlertRequest req = entry.payload;
        final long capturedEpoch = entry.contextEpoch;
        final AtomicBoolean settled = new AtomicBoolean(false);
        final Runnable[] entryWatchdog = new Runnable[1];
        final Runnable clearEntryWatchdog = () -> {
            if (entryWatchdog[0] != null) {
                FOREGROUND_HANDLER.removeCallbacks(entryWatchdog[0]);
                entryWatchdog[0] = null;
            }
        };
        final Runnable completeOnce = () -> {
            if (!settled.compareAndSet(false, true)) return;
            clearEntryWatchdog.run();
            if (FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch)) {
                finishForegroundEntry(entry);
            }
        };

        Runnable playVoice = () -> {
            if (settled.get() || !FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch)
                || req.revision != bindingRevision || !MainActivity.resumed || (!req.preview && !foregroundAlertsReady)) {
                completeOnce.run();
                return;
            }
            if (req.phrase.isEmpty()) {
                completeOnce.run();
                return;
            }
            clearEntryWatchdog.run();
            entryWatchdog[0] = () -> {
                if (!FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch) || settled.get()) return;
                if (alertPlayer != null) { try { alertPlayer.release(); } catch (Exception ignored) {} alertPlayer = null; }
                if (speech != null) { try { speech.setOnUtteranceProgressListener(null); speech.stop(); } catch (Exception ignored) {} }
                completeOnce.run();
            };
            FOREGROUND_HANDLER.postDelayed(entryWatchdog[0], FOREGROUND_VOICE_WATCHDOG_MS);

            if (req.voiceRawRes != 0) {
                try {
                    if (alertPlayer != null) { alertPlayer.release(); alertPlayer = null; }
                    final MediaPlayer voicePlayer = MediaPlayer.create(getContext(), req.voiceRawRes);
                    if (voicePlayer != null) {
                        alertPlayer = voicePlayer;
                        voicePlayer.setVolume(req.voiceVolume, req.voiceVolume);
                        voicePlayer.setOnCompletionListener(player -> {
                            if (FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch) && alertPlayer == player) alertPlayer = null;
                            try { player.release(); } catch (Exception ignored) {}
                            completeOnce.run();
                        });
                        voicePlayer.setOnErrorListener((player, what, extra) -> {
                            if (FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch) && alertPlayer == player) alertPlayer = null;
                            try { player.release(); } catch (Exception ignored) {}
                            completeOnce.run();
                            return true;
                        });
                        voicePlayer.start();
                        return;
                    }
                } catch (Exception ignored) {}
            }

            if (!speechReady || speech == null) {
                completeOnce.run();
                return;
            }
            final String utteranceId = UUID.randomUUID().toString();
            speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) {}
                @Override public void onDone(String id) {
                    if (utteranceId.equals(id)) FOREGROUND_HANDLER.post(completeOnce);
                }
                @Override public void onError(String id) {
                    if (utteranceId.equals(id)) FOREGROUND_HANDLER.post(completeOnce);
                }
            });
            android.os.Bundle params = new android.os.Bundle();
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, req.voiceVolume);
            int speakRes = speech.speak(req.phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            if (speakRes != TextToSpeech.SUCCESS) {
                completeOnce.run();
            }
        };

        if (!req.sound) {
            playVoice.run();
            return;
        }

        try {
            if (alertPlayer != null) { alertPlayer.release(); alertPlayer = null; }
            final MediaPlayer tonePlayer = MediaPlayer.create(getContext(), toneRawResForEvent(req.eventType));
            if (tonePlayer != null) {
                alertPlayer = tonePlayer;
                final AtomicBoolean toneDone = new AtomicBoolean(false);
                final Runnable finishTone = () -> {
                    if (!toneDone.compareAndSet(false, true)) return;
                    clearEntryWatchdog.run();
                    if (FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch) && alertPlayer == tonePlayer) alertPlayer = null;
                    try { tonePlayer.release(); } catch (Exception ignored) {}
                    if (FOREGROUND_ALERT_QUEUE.isEpochValid(capturedEpoch)) {
                        playVoice.run();
                    }
                };
                entryWatchdog[0] = finishTone;
                FOREGROUND_HANDLER.postDelayed(finishTone, FOREGROUND_TONE_MAX_MS);
                tonePlayer.setVolume(req.soundVolume, req.soundVolume);
                tonePlayer.setOnCompletionListener(player -> finishTone.run());
                tonePlayer.setOnErrorListener((player, what, extra) -> { finishTone.run(); return true; });
                tonePlayer.start();
                return;
            }
        } catch (Exception ignored) {}
        playVoice.run();
    }

    @PluginMethod public void playOperationalAlert(PluginCall call) {
        getActivity().runOnUiThread(()->{
            synchronized(DISPLAY_LOCK){
                boolean preview=call.getBoolean("preview",false);
                String contextKey=call.getString("contextKey","");
                String rawEventId=call.getString("eventId","");
                try {
                    JSONObject binding=new JSONObject(vault.get("alert_binding"));
                    if((!preview && (displayBlocked || !binding.optBoolean("foregroundEnabled"))) || !MainActivity.resumed
                       || call.getInt("revision",-1)!=bindingRevision || !binding.optString("contextKey").equals(contextKey)) {
                        if(!preview && !rawEventId.isEmpty() && !contextKey.isEmpty()){
                            try { releaseClaim(vault, contextKey, rawEventId); } catch (Exception ignored) {}
                        }
                        if(preview)call.reject("Alert context unavailable");
                        else {
                            JSObject dropped=new JSObject();dropped.put("accepted",false);dropped.put("status","dropped");
                            call.resolve(dropped);
                        }
                        return;
                    }
                    String phrase=call.getString("phrase","");
                    if(phrase.length()>160){
                        if(!preview && !rawEventId.isEmpty() && !contextKey.isEmpty()){try{releaseClaim(vault,contextKey,rawEventId);}catch(Exception ignored){}}
                        call.reject("Invalid alert");return;
                    }
                    String eventType=call.getString("eventType","");
                    if(preview && !phrase.isEmpty() && eventType.isEmpty()) eventType="order.created";
                    int voiceRawRes=phrase.isEmpty()?0:voiceRawResForEvent(eventType);
                    if(preview && !phrase.isEmpty() && voiceRawRes==0 && !speechReady){call.reject("Voice unavailable");return;}
                    String queueKey=preview ? ("preview:" + UUID.randomUUID()) : (!rawEventId.isEmpty() ? rawEventId : UUID.randomUUID().toString());
                    ForegroundAlertRequest req = new ForegroundAlertRequest(
                        contextKey,
                        rawEventId,
                        eventType,
                        call.getBoolean("sound", false),
                        volume(call.getDouble("soundVolume")),
                        phrase,
                        voiceRawRes,
                        volume(call.getDouble("voiceVolume")),
                        preview,
                        bindingRevision
                    );
                    BackgroundVoiceQueue.EnqueueResult<ForegroundAlertRequest> enq = FOREGROUND_ALERT_QUEUE.enqueueWithResult(queueKey, req);
                    if (enq.status == BackgroundVoiceQueue.EnqueueStatus.STARTED && enq.entry != null) {
                        startForegroundEntry(enq.entry);
                    } else if (enq.status == BackgroundVoiceQueue.EnqueueStatus.FULL && !preview && !rawEventId.isEmpty()) {
                        releaseClaim(vault, contextKey, rawEventId);
                    }
                    JSObject res = new JSObject();
                    res.put("accepted", enq.status == BackgroundVoiceQueue.EnqueueStatus.STARTED || enq.status == BackgroundVoiceQueue.EnqueueStatus.QUEUED);
                    res.put("status", enq.status.name().toLowerCase(Locale.ROOT));
                    call.resolve(res);
                }catch(Exception ignored){
                    if(!preview && !rawEventId.isEmpty() && !contextKey.isEmpty()){
                        try { releaseClaim(vault, contextKey, rawEventId); } catch (Exception ignoredRelease) {}
                    }
                    call.reject("Operational audio unavailable");
                }
            }
        });
    }
    @Override public void load() { vault = new SecureVault(getContext()); instance=this; foregroundAlertsReady=false;
        speech=new TextToSpeech(getContext(),status->{if(status==TextToSpeech.SUCCESS && speech!=null){speechReady=speech.setLanguage(new Locale("pt","BR"))>=TextToSpeech.LANG_AVAILABLE;}});
        handleTap(getActivity().getIntent()); }
    @Override protected void handleOnPause(){stopOperationalAudio(true);}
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
    @PluginMethod public void clear(PluginCall call) {
        synchronized(DISPLAY_LOCK) {
            pausedReleasedEventIds.clear();
            pausedReleasedContextKey = "";
        }
        try {vault.clear();call.resolve();}catch(Exception e){call.reject("Secure storage clear failed");}
    }
    @PluginMethod public void configureAlerts(PluginCall call) {
        synchronized(DISPLAY_LOCK) {
            try {
                int revision=call.getInt("revision",0);
                if(revision<bindingRevision){
                    JSObject stale=new JSObject();stale.put("releasedEventIds",new com.getcapacitor.JSArray());
                    call.resolve(stale);return;
                }
                bindingRevision=revision;
                boolean enabled=call.getBoolean("enabled",false);
                if(!enabled) displayBlocked=true;
                String context=call.getString("contextKey","");
                String previous=vault.get("alert_binding");
                boolean foregroundEnabled=enabled && call.getBoolean("foregroundEnabled",false);
                JSONObject next=new JSONObject().put("contextKey",context).put("enabled",enabled).put("foregroundEnabled",foregroundEnabled);
                vault.put("alert_binding",next.toString());
                boolean switchedOrDisabled = previous==null || !new JSONObject(previous).optString("contextKey").equals(context) || !enabled;
                if(switchedOrDisabled) {
                    pausedReleasedEventIds.clear();
                    pausedReleasedContextKey = "";
                    PedeHubMessagingService.cancelPendingVoice();
                    cancelOrderNotificationsOnly();
                    getActivity().runOnUiThread(this::stopOperationalAudio);
                }
                foregroundAlertsReady=foregroundEnabled;displayBlocked=!enabled;
                com.getcapacitor.JSArray releasedArr = new com.getcapacitor.JSArray();
                if (!switchedOrDisabled && foregroundEnabled && MainActivity.resumed && !context.isEmpty() && context.equals(pausedReleasedContextKey)) {
                    for (String releasedId : pausedReleasedEventIds) {
                        releasedArr.put(releasedId);
                    }
                    pausedReleasedEventIds.clear();
                }
                JSObject res = new JSObject();
                res.put("releasedEventIds", releasedArr);
                call.resolve(res);
            }catch(Exception e){displayBlocked=true;foregroundAlertsReady=false;call.reject("Alert binding unavailable");}
        }
    }
    @PluginMethod public void claimEvent(PluginCall call) {
        synchronized(DISPLAY_LOCK) {try {
            boolean claimed=claim(vault,call.getString("contextKey"),call.getString("eventId"));
            JSObject result=new JSObject();result.put("claimed",claimed);call.resolve(result);
        }catch(Exception e){call.reject("Alert storage unavailable");}}
    }
    @PluginMethod public void releaseEventClaim(PluginCall call) {
        synchronized(DISPLAY_LOCK) {try {
            String ctx=call.getString("contextKey",""),ev=call.getString("eventId","");
            if(!ctx.isEmpty() && !ev.isEmpty()) releaseClaim(vault,ctx,ev);
            call.resolve();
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

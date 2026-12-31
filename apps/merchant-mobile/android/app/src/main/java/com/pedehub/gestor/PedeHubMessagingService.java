package com.pedehub.gestor;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/** The sole alert owner. Data-only FCM avoids duplicate automatic OS notifications. */
public class PedeHubMessagingService extends FirebaseMessagingService {
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final BackgroundVoiceQueue<VoiceRequest> VOICE_QUEUE = new BackgroundVoiceQueue<>();
    private static MediaPlayer activeVoicePlayer;
    private static TextToSpeech activeVoiceTts;

    private static final class VoiceRequest {
        final Context appContext;
        final String eventType;
        final String origin;
        final String paymentCondition;
        final boolean afterTone;
        final float voiceVolume;
        final String installation;
        final String generation;
        final String contextKey;
        final String displayChannel;

        VoiceRequest(
            Context appContext,
            String eventType,
            String origin,
            String paymentCondition,
            boolean afterTone,
            float voiceVolume,
            String installation,
            String generation,
            String contextKey,
            String displayChannel
        ) {
            this.appContext = appContext;
            this.eventType = eventType;
            this.origin = origin;
            this.paymentCondition = paymentCondition;
            this.afterTone = afterTone;
            this.voiceVolume = voiceVolume;
            this.installation = installation;
            this.generation = generation;
            this.contextKey = contextKey;
            this.displayChannel = displayChannel;
        }
    }

    /** Cancela imediatamente qualquer voz em segundo plano pendente ou ativa (logout, troca de contexto, rotação). */
    static void cancelPendingVoice() {
        VOICE_QUEUE.cancelAll();
        MAIN_HANDLER.post(() -> {
            synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                if (activeVoicePlayer != null) {
                    try { activeVoicePlayer.release(); } catch (Exception ignored) {}
                    activeVoicePlayer = null;
                }
                if (activeVoiceTts != null) {
                    try { activeVoiceTts.stop(); activeVoiceTts.shutdown(); } catch (Exception ignored) {}
                    activeVoiceTts = null;
                }
            }
        });
    }

    static int toneRawResForEvent(String eventType) {
        switch (NotificationDisplay.resolveToneResourceNameForEvent(eventType)) {
            case "new_order": return R.raw.new_order;
            case "tone_courier_arrived": return R.raw.tone_courier_arrived;
            case "tone_order_canceled": return R.raw.tone_order_canceled;
            case "tone_order_ready": return R.raw.tone_order_ready;
            case "tone_order_acceptance_delayed": return R.raw.tone_order_acceptance_delayed;
            case "tone_order_preparation_delayed": return R.raw.tone_order_preparation_delayed;
            case "tone_courier_waiting_delayed": return R.raw.tone_courier_waiting_delayed;
            case "tone_integration_degraded": return R.raw.tone_integration_degraded;
            case "tone_integration_recovered": return R.raw.tone_integration_recovered;
            case "tone_printing_failed": return R.raw.tone_printing_failed;
            case "tone_inventory_alert": return R.raw.tone_inventory_alert;
            default: return R.raw.alert_chime;
        }
    }

    static int voiceRawResForEvent(String eventType) {
        return voiceRawResForEvent(eventType, null);
    }

    static int voiceRawResForEvent(String eventType, String paymentCondition) {
        String name = NotificationDisplay.resolveVoiceResourceNameForEvent(eventType, paymentCondition);
        if (name == null) return 0;
        switch (name) {
            case "merchant_audio_new_order": return R.raw.merchant_audio_new_order;
            case "merchant_audio_new_order_need_confirm": return R.raw.merchant_audio_new_order_need_confirm;
            case "merchant_audio_courier_arrived_online_payment": return R.raw.merchant_audio_courier_arrived_online_payment;
            default: return 0;
        }
    }

    static String genericTitleForEvent(String eventType) {
        if (eventType == null) return "PedeHub Gestor";
        switch (eventType) {
            case "order.created": return "Novo pedido recebido";
            case "order.acceptance_delayed": return "Pedido aguardando aceite";
            case "order.preparation_delayed": return "Preparo em atraso";
            case "order.ready": return "Pedido pronto";
            case "order.canceled": return "Pedido cancelado";
            case "courier.arrived_at_store": return "Entregador chegou à loja";
            case "courier.waiting_pickup_delayed": return "Entregador aguardando retirada";
            case "integration.degraded": return "Atenção na integração";
            case "integration.recovered": return "Integração normalizada";
            case "printing.job_failed": return "Falha na impressão";
            case "inventory.negative_stock": return "Saldo negativo no estoque";
            case "inventory.out_of_stock": return "Item sem estoque";
            case "inventory.low_stock": return "Estoque baixo";
            case "inventory.production_needed": return "Necessidade de produção";
            case "pricing.negative_contribution": return "Contribuição negativa";
            case "pricing.margin_below_target": return "Margem abaixo da meta";
            default: return "PedeHub Gestor";
        }
    }

    static String genericPhraseForEvent(String eventType, String origin) {
        if (eventType == null) return "Atualização na operação.";
        switch (eventType) {
            case "order.created": return "Novo pedido recebido.";
            case "order.acceptance_delayed": return "Atenção: pedido aguardando aceite.";
            case "order.preparation_delayed": return "Atenção: preparo em atraso.";
            case "order.ready": return "Pedido pronto.";
            case "order.canceled": return "Pedido cancelado.";
            case "courier.arrived_at_store":
                if ("99food".equals(origin)) return "Entregador da 99Food chegou.";
                if ("ifood".equals(origin)) return "Entregador do iFood chegou.";
                return "Entregador chegou.";
            case "courier.waiting_pickup_delayed": return "Entregador aguardando retirada.";
            case "integration.degraded": return "Atenção: integração precisa de verificação.";
            case "integration.recovered": return "Integração recuperada.";
            case "printing.job_failed": return "Atenção: falha na impressão de pedido.";
            case "inventory.negative_stock": return "Alerta crítico de saldo negativo no estoque.";
            case "inventory.out_of_stock": return "Alerta: item de estoque zerado.";
            case "inventory.low_stock": return "Alerta de estoque baixo.";
            case "inventory.production_needed": return "Necessidade de produção no estoque.";
            case "pricing.negative_contribution": return "Atenção: produto com contribuição negativa.";
            case "pricing.margin_below_target": return "Atenção: margem abaixo da meta.";
            default: return "Atualização na operação.";
        }
    }

    private boolean isVoiceStillAuthorized(
        Context appContext,
        String expectedInstallation,
        String expectedGeneration,
        String expectedContext,
        String displayChannel,
        long capturedEpoch
    ) {
        if (!VOICE_QUEUE.isEpochValid(capturedEpoch)) return false;
        try {
            if (PedeHubSecurePlugin.displayBlocked) return false;
            if (!NotificationManagerCompat.from(appContext).areNotificationsEnabled()) return false;
            NotificationManager manager = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return false;
            NotificationChannel ch = manager.getNotificationChannel(displayChannel);
            if (ch == null || ch.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
            SecureVault vault = new SecureVault(appContext);
            String raw = vault.get("native_binding");
            if (raw == null) return false;
            JSONObject binding = new JSONObject(raw);
            if (!binding.optBoolean("enabled")
                || !expectedInstallation.equals(binding.optString("installationId"))
                || !expectedGeneration.equals(String.valueOf(binding.getLong("generation")))) {
                return false;
            }
            String alertRaw = vault.get("alert_binding");
            if (alertRaw == null) return false;
            JSONObject alertBinding = new JSONObject(alertRaw);
            return alertBinding.optBoolean("enabled")
                && expectedContext.equals(alertBinding.optString("contextKey"));
        } catch (Exception ignored) {
            return false;
        }
    }

    private static float clampVolume(String raw) {
        if (raw == null) return 0.9f;
        try {
            float v = Float.parseFloat(raw);
            if (!Float.isFinite(v)) return 0.9f;
            return Math.max(0f, Math.min(1f, v));
        } catch (Exception ignored) {
            return 0.9f;
        }
    }

    private void finishVoiceEntry(BackgroundVoiceQueue.Entry<VoiceRequest> entry) {
        BackgroundVoiceQueue.Entry<VoiceRequest> next =
            VOICE_QUEUE.completeAndNext(entry.eventId, entry.contextEpoch);
        if (next != null) {
            startVoiceEntry(next);
        }
    }

    private static final long VOICE_WATCHDOG_MS = 12_000L;

    private void startVoiceEntry(BackgroundVoiceQueue.Entry<VoiceRequest> entry) {
        final VoiceRequest req = entry.payload;
        final int rawRes = voiceRawResForEvent(req.eventType, req.paymentCondition);
        final String phrase = genericPhraseForEvent(req.eventType, req.origin);
        final long capturedEpoch = entry.contextEpoch;
        final float clampedVolume = Math.max(0f, Math.min(1f, req.voiceVolume));
        final java.util.concurrent.atomic.AtomicBoolean settled = new java.util.concurrent.atomic.AtomicBoolean(false);
        final Runnable[] watchdogHolder = new Runnable[1];
        final Runnable completeOnce = () -> {
            if (!settled.compareAndSet(false, true)) return;
            if (watchdogHolder[0] != null) MAIN_HANDLER.removeCallbacks(watchdogHolder[0]);
            // Only advance the queue if this entry still belongs to the active context epoch.
            if (VOICE_QUEUE.isEpochValid(capturedEpoch)) {
                finishVoiceEntry(entry);
            }
        };
        final Runnable watchdog = () -> {
            synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                if (!VOICE_QUEUE.isEpochValid(capturedEpoch) || settled.get()) return;
                if (activeVoicePlayer != null) {
                    try { activeVoicePlayer.release(); } catch (Exception ignored) {}
                    activeVoicePlayer = null;
                }
                if (activeVoiceTts != null) {
                    try { activeVoiceTts.stop(); activeVoiceTts.shutdown(); } catch (Exception ignored) {}
                    activeVoiceTts = null;
                }
            }
            completeOnce.run();
        };
        watchdogHolder[0] = watchdog;
        long delayMs = NotificationDisplay.backgroundVoiceDelayMs(req.eventType, req.afterTone);
        MAIN_HANDLER.postDelayed(watchdog, delayMs + VOICE_WATCHDOG_MS);
        MAIN_HANDLER.postDelayed(() -> {
            synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                if (settled.get()) return;
                // Revalida binding, contexto, geração, permissão e canal IMEDIATAMENTE antes de reproduzir áudio.
                if (!isVoiceStillAuthorized(req.appContext, req.installation, req.generation, req.contextKey, req.displayChannel, capturedEpoch)) {
                    completeOnce.run();
                    return;
                }
                if (activeVoicePlayer != null) {
                    try { activeVoicePlayer.release(); } catch (Exception ignored) {}
                    activeVoicePlayer = null;
                }
                if (activeVoiceTts != null) {
                    try { activeVoiceTts.stop(); activeVoiceTts.shutdown(); } catch (Exception ignored) {}
                    activeVoiceTts = null;
                }
                if (rawRes != 0) {
                    try {
                        MediaPlayer player = MediaPlayer.create(req.appContext, rawRes);
                        if (player != null) {
                            player.setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build());
                            player.setVolume(clampedVolume, clampedVolume);
                            activeVoicePlayer = player;
                            player.setOnCompletionListener(mp -> {
                                synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                                    if (activeVoicePlayer == mp) activeVoicePlayer = null;
                                }
                                mp.release();
                                completeOnce.run();
                            });
                            player.setOnErrorListener((mp, what, extra) -> {
                                synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                                    if (activeVoicePlayer == mp) activeVoicePlayer = null;
                                }
                                mp.release();
                                completeOnce.run();
                                return true;
                            });
                            player.start();
                            return;
                        }
                    } catch (Exception ignored) { /* fallback to TTS */ }
                }
                try {
                    final AtomicReference<TextToSpeech> ttsRef = new AtomicReference<>();
                    TextToSpeech tts = new TextToSpeech(req.appContext, status -> MAIN_HANDLER.post(() -> {
                        synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                            if (settled.get()) return;
                            TextToSpeech engine = ttsRef.get();
                            if (engine == null) {
                                completeOnce.run();
                                return;
                            }
                            if (status != TextToSpeech.SUCCESS
                                || !isVoiceStillAuthorized(req.appContext, req.installation, req.generation, req.contextKey, req.displayChannel, capturedEpoch)) {
                                if (activeVoiceTts == engine) activeVoiceTts = null;
                                try { engine.shutdown(); } catch (Exception ignored) {}
                                completeOnce.run();
                                return;
                            }
                            int lang = engine.setLanguage(new Locale("pt", "BR"));
                            if (lang < TextToSpeech.LANG_AVAILABLE) {
                                if (activeVoiceTts == engine) activeVoiceTts = null;
                                try { engine.shutdown(); } catch (Exception ignored) {}
                                completeOnce.run();
                                return;
                            }
                            engine.setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build());
                            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                @Override public void onStart(String utteranceId) {}
                                @Override public void onDone(String utteranceId) {
                                    MAIN_HANDLER.post(() -> {
                                        synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                                            if (activeVoiceTts == engine) activeVoiceTts = null;
                                        }
                                        try { engine.shutdown(); } catch (Exception ignored) {}
                                        completeOnce.run();
                                    });
                                }
                                @Override public void onError(String utteranceId) {
                                    MAIN_HANDLER.post(() -> {
                                        synchronized (PedeHubSecurePlugin.DISPLAY_LOCK) {
                                            if (activeVoiceTts == engine) activeVoiceTts = null;
                                        }
                                        try { engine.shutdown(); } catch (Exception ignored) {}
                                        completeOnce.run();
                                    });
                                }
                            });
                            Bundle params = new Bundle();
                            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, clampedVolume);
                            int speakResult = engine.speak(phrase, TextToSpeech.QUEUE_FLUSH, params, UUID.randomUUID().toString());
                            if (speakResult != TextToSpeech.SUCCESS) {
                                if (activeVoiceTts == engine) activeVoiceTts = null;
                                try { engine.shutdown(); } catch (Exception ignored) {}
                                completeOnce.run();
                            }
                        }
                    }));
                    ttsRef.set(tts);
                    activeVoiceTts = tts;
                } catch (Exception ignored) {
                    completeOnce.run();
                }
            }
        }, delayMs);
    }

    private void playBackgroundVoice(
        String eventId,
        String eventType,
        String origin,
        String paymentCondition,
        boolean afterTone,
        float voiceVolume,
        String installation,
        String generation,
        String contextKey,
        String displayChannel
    ) {
        VoiceRequest req = new VoiceRequest(
            getApplicationContext(),
            eventType,
            origin,
            paymentCondition,
            afterTone,
            voiceVolume,
            installation,
            generation,
            contextKey,
            displayChannel
        );
        BackgroundVoiceQueue.Entry<VoiceRequest> entry = VOICE_QUEUE.enqueue(eventId, req);
        if (entry != null) {
            startVoiceEntry(entry);
        }
    }

    @Override public void onNewToken(String token) {
        // Never persist/log token in plain text. Disable stale binding until authenticated reconciliation.
        cancelPendingVoice();
        synchronized(PedeHubSecurePlugin.DISPLAY_LOCK){try{new SecureVault(this).remove("native_binding");}catch(Exception ignored){}}
        if(PedeHubSecurePlugin.instance!=null)PedeHubSecurePlugin.instance.notifyTokenRotated();
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> data=message.getData();
        String event=data.get("eventId"),generation=data.get("generation"),installation=data.get("installationId");
        if(event==null||!event.matches("[a-fA-F0-9-]{36}")||generation==null||installation==null)return;
        String alertMode=data.get("alertMode");
        if("off".equals(alertMode))return;
        synchronized(PedeHubSecurePlugin.DISPLAY_LOCK) {
            try {
                SecureVault vault=new SecureVault(this);
                String raw=vault.get("native_binding");
                if(raw==null)return;
                JSONObject binding=new JSONObject(raw);
                if(!binding.optBoolean("enabled")||!installation.equals(binding.optString("installationId"))||!generation.equals(String.valueOf(binding.getLong("generation"))))return;
                String identity=installation+":"+generation+":"+event;
                String alertRaw=vault.get("alert_binding");
                if(alertRaw==null)return;
                JSONObject alertBinding=new JSONObject(alertRaw);
                if(!alertBinding.optBoolean("enabled"))return;
                String context=alertBinding.optString("contextKey");
                // Foreground feed owns audible alerts when the authenticated client is ready.
                // Otherwise keep the existing Android notification as the background fallback.
                if(MainActivity.resumed && PedeHubSecurePlugin.foregroundAlertsReady && alertBinding.optBoolean("foregroundEnabled") && PedeHubSecurePlugin.instance!=null){
                    PedeHubSecurePlugin.instance.emit(event,generation,installation,false);
                    return;
                }
                String channelId=data.get("channel");
                if(channelId==null||!channelId.matches("orders_([a-z0-9_]+_)?(sound|silent)_(vibrate|quiet)(_v2)?"))channelId="orders_silent_quiet";
                boolean sound=data.containsKey("sound")?"1".equals(data.get("sound")):channelId.contains("_sound_");
                boolean vibrate=data.containsKey("vibrate")?"1".equals(data.get("vibrate")):channelId.contains("_vibrate");
                boolean voice="1".equals(data.get("voice"));
                String eventType=data.get("eventType");
                String origin=data.get("origin");
                channelId=NotificationDisplay.resolveNotificationChannelId(eventType, sound, vibrate);

                NotificationManager manager=(NotificationManager)getSystemService(Context.NOTIFICATION_SERVICE);
                if(manager==null)return;
                if(manager.getNotificationChannel(channelId)==null){
                    int targetImportance=NotificationManager.IMPORTANCE_HIGH;
                    boolean targetHasSound=sound;
                    boolean targetVibrate=vibrate;
                    Uri preservedCustomSound=null;
                    if(sound){
                        for(String legacyId:NotificationDisplay.legacySoundChannelIds(eventType,vibrate)){
                            NotificationChannel legacy=manager.getNotificationChannel(legacyId);
                            if(legacy!=null){
                                Uri legacySound=legacy.getSound();
                                int effective=NotificationDisplay.resolveEffectiveChannelImportance(legacy.getImportance(),legacySound!=null,NotificationManager.IMPORTANCE_HIGH);
                                targetImportance=Math.min(targetImportance,effective);
                                if(effective==NotificationManager.IMPORTANCE_NONE || legacySound==null){
                                    targetHasSound=false;
                                } else if(preservedCustomSound==null && NotificationDisplay.shouldPreserveLegacyCustomSound(legacySound.toString(),getPackageName())){
                                    preservedCustomSound=legacySound;
                                }
                                targetVibrate=NotificationDisplay.resolveEffectiveVibration(true,legacy.shouldVibrate(),targetVibrate);
                            }
                        }
                    }
                    String channelLabel=sound
                        ?("order.created".equals(eventType)?"Novos pedidos com som":"Alertas de "+genericTitleForEvent(eventType))
                        :"Pedidos silenciosos";
                    NotificationChannel channel=new NotificationChannel(channelId,channelLabel+(targetVibrate?" e vibração":""),targetImportance);
                    channel.enableVibration(targetVibrate);
                    channel.setVibrationPattern(targetVibrate?new long[]{0,180,100,180}:new long[]{0});
                    int soundRes=toneRawResForEvent(eventType);
                    Uri finalSound=!targetHasSound?null:(preservedCustomSound!=null?preservedCustomSound:Uri.parse("android.resource://"+getPackageName()+"/"+soundRes));
                    channel.setSound(finalSound,new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
                    manager.createNotificationChannel(channel);
                }

                Intent intent=new Intent(this,MainActivity.class)
                    .putExtra("eventId",event)
                    .putExtra("generation",generation)
                    .putExtra("installationId",installation)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent tap=PendingIntent.getActivity(this,identity.hashCode(),intent,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
                final String displayChannel=channelId;
                final String title=genericTitleForEvent(eventType);
                final String text="Abra o PedeHub Gestor para conferir.";
                boolean posted=NotificationDisplay.post(
                    () -> NotificationManagerCompat.from(this).areNotificationsEnabled()
                        && manager.getNotificationChannel(displayChannel)!=null
                        && manager.getNotificationChannel(displayChannel).getImportance()!=NotificationManager.IMPORTANCE_NONE,
                    new NotificationDisplay.Claim() {
                        public boolean acquire() throws Exception {return PedeHubSecurePlugin.claim(vault,context,event);}
                        public void release() throws Exception {PedeHubSecurePlugin.releaseClaim(vault,context,event);}
                    },
                    () -> manager.notify(event,event.hashCode(),new NotificationCompat.Builder(this,displayChannel)
                        .setSmallIcon(R.drawable.ic_stat_pedehub)
                        .setContentTitle(title)
                        .setContentText(text)
                        .setContentIntent(tap)
                        .setAutoCancel(true)
                        .setPriority(NotificationCompat.PRIORITY_HIGH)
                        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                        .build())
                );
                if(posted && voice){
                    playBackgroundVoice(
                        event,
                        eventType,
                        origin,
                        data.get("paymentCondition"),
                        sound,
                        clampVolume(data.get("voiceVolume")),
                        installation,
                        generation,
                        context,
                        displayChannel
                    );
                }
                if(PedeHubSecurePlugin.instance!=null)PedeHubSecurePlugin.instance.emit(event,generation,installation,false);
            }catch(Exception ignored){ /* fail closed: no payload/log or display after vault failure */ }
        }
    }
}

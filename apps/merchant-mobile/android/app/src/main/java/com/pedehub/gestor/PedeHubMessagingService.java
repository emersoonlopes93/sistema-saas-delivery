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

    static int voiceRawResForEvent(String eventType) {
        if ("order.created".equals(eventType)) return R.raw.merchant_audio_new_order;
        if ("order.acceptance_delayed".equals(eventType)) return R.raw.merchant_audio_new_order_need_confirm;
        if ("courier.arrived_at_store".equals(eventType)) return R.raw.merchant_audio_courier_arrived_online_payment;
        return 0;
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

    private void playBackgroundVoice(String eventType, String origin, boolean afterTone) {
        final Context appContext = getApplicationContext();
        final int rawRes = voiceRawResForEvent(eventType);
        final String phrase = genericPhraseForEvent(eventType, origin);
        long delayMs = afterTone ? 600L : 0L;
        MAIN_HANDLER.postDelayed(() -> {
            if (rawRes != 0) {
                try {
                    MediaPlayer player = MediaPlayer.create(appContext, rawRes);
                    if (player != null) {
                        player.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build());
                        player.setOnCompletionListener(MediaPlayer::release);
                        player.setOnErrorListener((mp, what, extra) -> {
                            mp.release();
                            return true;
                        });
                        player.start();
                        return;
                    }
                } catch (Exception ignored) { /* fallback to TTS */ }
            }
            try {
                final AtomicReference<TextToSpeech> ttsRef = new AtomicReference<>();
                TextToSpeech tts = new TextToSpeech(appContext, status -> {
                    TextToSpeech engine = ttsRef.get();
                    if (engine == null) return;
                    if (status != TextToSpeech.SUCCESS) {
                        engine.shutdown();
                        return;
                    }
                    int lang = engine.setLanguage(new Locale("pt", "BR"));
                    if (lang < TextToSpeech.LANG_AVAILABLE) {
                        engine.shutdown();
                        return;
                    }
                    engine.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build());
                    engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String utteranceId) {}
                        @Override public void onDone(String utteranceId) {
                            MAIN_HANDLER.post(engine::shutdown);
                        }
                        @Override public void onError(String utteranceId) {
                            MAIN_HANDLER.post(engine::shutdown);
                        }
                    });
                    Bundle params = new Bundle();
                    params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 0.9f);
                    engine.speak(phrase, TextToSpeech.QUEUE_FLUSH, params, UUID.randomUUID().toString());
                });
                ttsRef.set(tts);
            } catch (Exception ignored) { /* best-effort background voice */ }
        }, delayMs);
    }

    @Override public void onNewToken(String token) {
        // Never persist/log token in plain text. Disable stale binding until authenticated reconciliation.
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
                String eventType=data.get("eventType");
                String origin=data.get("origin");
                String channelId=data.get("channel");
                if(channelId==null||!channelId.matches("orders_(sound|silent)_(vibrate|quiet)"))channelId="orders_silent_quiet";
                boolean sound=data.containsKey("sound")?"1".equals(data.get("sound")):channelId.startsWith("orders_sound_");
                boolean vibrate=data.containsKey("vibrate")?"1".equals(data.get("vibrate")):channelId.endsWith("_vibrate");
                boolean voice="1".equals(data.get("voice"));
                channelId="orders_"+(sound?"sound":"silent")+"_"+(vibrate?"vibrate":"quiet");

                NotificationManager manager=(NotificationManager)getSystemService(Context.NOTIFICATION_SERVICE);
                if(manager==null)return;
                NotificationChannel channel=new NotificationChannel(channelId,"Pedidos "+(sound?"com som":"silenciosos")+(vibrate?" e vibração":""),NotificationManager.IMPORTANCE_HIGH);
                channel.enableVibration(vibrate);
                channel.setVibrationPattern(vibrate?new long[]{0,180,100,180}:new long[]{0});
                channel.setSound(sound?Uri.parse("android.resource://"+getPackageName()+"/"+R.raw.new_order):null,new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
                manager.createNotificationChannel(channel);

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
                    playBackgroundVoice(eventType, origin, sound);
                }
                if(PedeHubSecurePlugin.instance!=null)PedeHubSecurePlugin.instance.emit(event,generation,installation,false);
            }catch(Exception ignored){ /* fail closed: no payload/log or display after vault failure */ }
        }
    }
}

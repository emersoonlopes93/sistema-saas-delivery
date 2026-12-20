package com.pedehub.gestor;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import org.json.JSONObject;

/** The sole alert owner. Data-only FCM avoids duplicate automatic OS notifications. */
public class PedeHubMessagingService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        // Never persist/log token in plain text. Disable stale binding until authenticated reconciliation.
        synchronized(PedeHubSecurePlugin.DISPLAY_LOCK){try{new SecureVault(this).remove("native_binding");}catch(Exception ignored){}}
        if(PedeHubSecurePlugin.instance!=null)PedeHubSecurePlugin.instance.notifyTokenRotated();
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> data=message.getData();String event=data.get("eventId"),generation=data.get("generation"),installation=data.get("installationId");
        if(event==null||!event.matches("[a-fA-F0-9-]{36}")||generation==null||installation==null)return;
        synchronized(PedeHubSecurePlugin.DISPLAY_LOCK) {
            try {
                SecureVault vault=new SecureVault(this);String raw=vault.get("native_binding");if(raw==null)return;
                JSONObject binding=new JSONObject(raw);
                if(!binding.optBoolean("enabled")||!installation.equals(binding.optString("installationId"))||!generation.equals(String.valueOf(binding.getLong("generation"))))return;
                String identity=installation+":"+generation+":"+event;
                String alertRaw=vault.get("alert_binding");if(alertRaw==null)return;
                JSONObject alertBinding=new JSONObject(alertRaw);
                String context=alertBinding.optString("contextKey");
                // Foreground feed owns audible alerts when the authenticated client is ready.
                // Otherwise keep the existing Android notification as the background fallback.
                if(MainActivity.resumed && PedeHubSecurePlugin.foregroundAlertsReady && alertBinding.optBoolean("foregroundEnabled") && PedeHubSecurePlugin.instance!=null){
                    PedeHubSecurePlugin.instance.emit(event,generation,installation,false);
                    return;
                }
                String channelId=data.get("channel");
                if(channelId==null||!channelId.matches("orders_(sound|silent)_(vibrate|quiet)"))channelId="orders_silent_quiet";
                boolean sound=channelId.startsWith("orders_sound_"),vibrate=channelId.endsWith("_vibrate");
                NotificationManager manager=(NotificationManager)getSystemService(Context.NOTIFICATION_SERVICE);
                NotificationChannel channel=new NotificationChannel(channelId,"Pedidos "+(sound?"com som":"silenciosos")+(vibrate?" e vibração":""),NotificationManager.IMPORTANCE_HIGH);
                channel.enableVibration(vibrate);channel.setVibrationPattern(vibrate?new long[]{0,180,100,180}:new long[]{0});
                channel.setSound(sound?Uri.parse("android.resource://"+getPackageName()+"/"+R.raw.new_order):null,new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());manager.createNotificationChannel(channel);
                Intent intent=new Intent(this,MainActivity.class).putExtra("eventId",event).putExtra("generation",generation).putExtra("installationId",installation).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent tap=PendingIntent.getActivity(this,identity.hashCode(),intent,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
                final String displayChannel=channelId;
                NotificationDisplay.post(
                    () -> NotificationManagerCompat.from(this).areNotificationsEnabled()
                        && manager.getNotificationChannel(displayChannel).getImportance()!=NotificationManager.IMPORTANCE_NONE,
                    new NotificationDisplay.Claim() {
                        public boolean acquire() throws Exception {return PedeHubSecurePlugin.claim(vault,context,event);}
                        public void release() throws Exception {PedeHubSecurePlugin.releaseClaim(vault,context,event);}
                    },
                    () -> manager.notify(event,event.hashCode(),new NotificationCompat.Builder(this,displayChannel).setSmallIcon(R.drawable.ic_stat_pedehub).setContentTitle("PedeHub Gestor").setContentText("Há uma atualização na operação. Abra o gestor para conferir.").setContentIntent(tap).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build())
                );
                if(PedeHubSecurePlugin.instance!=null)PedeHubSecurePlugin.instance.emit(event,generation,installation,false);
            }catch(Exception ignored){ /* fail closed: no payload/log or display after vault failure */ }
        }
    }
}

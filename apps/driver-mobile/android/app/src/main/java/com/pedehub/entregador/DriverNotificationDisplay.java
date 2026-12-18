package com.pedehub.entregador;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * Exibição genérica sem PII na tela bloqueada + deduplicação de eventos FCM para o Entregador.
 */
final class DriverNotificationDisplay {
    static final String CHANNEL_ID = "pedehub_driver_runs";
    private static final int MAX_DEDUPE = 200;
    private static final Set<String> SEEN = Collections.synchronizedSet(new LinkedHashSet<>());

    static boolean shouldDisplay(Map<String, String> data) {
        if (data == null) return false;
        String eventId = data.get("eventId");
        String installationId = data.get("installationId");
        if (eventId == null || eventId.isEmpty() || installationId == null || installationId.isEmpty()) {
            return false;
        }
        synchronized (SEEN) {
            if (SEEN.contains(eventId)) return false;
            if (SEEN.size() >= MAX_DEDUPE) {
                String oldest = SEEN.iterator().next();
                SEEN.remove(oldest);
            }
            SEEN.add(eventId);
            return true;
        }
    }

    static String genericTitle() {
        return "PedeHub Entregador";
    }

    static String genericBody() {
        return "Você tem uma atualização de corrida. Toque para conferir.";
    }

    static void show(Context context, Map<String, String> data) {
        if (!shouldDisplay(data)) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "Corridas do entregador", NotificationManager.IMPORTANCE_HIGH);
            nm.createNotificationChannel(ch);
        }

        Intent intent = new Intent(context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("pedehub_route", "/runs");
        PendingIntent pi = PendingIntent.getActivity(
                context,
                data.get("eventId").hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(genericTitle())
                .setContentText(genericBody())
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentIntent(pi);

        nm.notify(data.get("eventId").hashCode(), b.build());
    }
}

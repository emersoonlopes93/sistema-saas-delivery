package com.pedehub.gestor;

import java.util.function.BooleanSupplier;

/** Shared claim is consumed only when Android can accept the display. Caller holds DISPLAY_LOCK. */
final class NotificationDisplay {
    interface Claim {
        boolean acquire() throws Exception;
        void release() throws Exception;
    }
    static boolean post(BooleanSupplier permitted, Claim claim, Runnable display) throws Exception {
        if (!permitted.getAsBoolean() || !claim.acquire()) return false;
        try {
            display.run();
            // Android can silently suppress notify() if permission/channel changes during posting.
            if (!permitted.getAsBoolean()) { claim.release(); return false; }
            return true;
        } catch (RuntimeException failedDisplay) {
            claim.release();
            return false;
        }
    }
    static String resolveNotificationChannelId(String eventType, boolean sound, boolean vibrate) {
        String vib = vibrate ? "vibrate" : "quiet";
        if (!sound) return "orders_silent_" + vib;
        if ("order.created".equals(eventType)) return "orders_new_order_sound_" + vib;
        return "orders_alerts_sound_" + vib;
    }

    static String resolveNotificationChannelId(boolean sound, boolean vibrate) {
        return resolveNotificationChannelId("order.created", sound, vibrate);
    }

    static String[] legacySoundChannelIds(boolean vibrate) {
        String vib = vibrate ? "vibrate" : "quiet";
        return new String[] { "orders_sound_" + vib + "_v2", "orders_sound_" + vib };
    }

    static long backgroundVoiceDelayMs(String eventType, boolean afterTone) {
        if (!afterTone) return 0L;
        return "order.created".equals(eventType) ? 4_300L : 900L;
    }

    static int resolveEffectiveChannelImportance(int legacyImportance, boolean legacyHasSound, int defaultImportance) {
        if (legacyImportance == 0) return 0; // IMPORTANCE_NONE: preserve user block
        if (!legacyHasSound) return Math.min(defaultImportance, 2); // IMPORTANCE_LOW: preserve user mute
        return defaultImportance;
    }
}

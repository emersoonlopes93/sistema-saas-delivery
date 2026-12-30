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
    static String resolveNotificationChannelId(boolean sound, boolean vibrate) {
        return sound
            ? ("orders_sound_" + (vibrate ? "vibrate" : "quiet") + "_v2")
            : ("orders_silent_" + (vibrate ? "vibrate" : "quiet"));
    }
}

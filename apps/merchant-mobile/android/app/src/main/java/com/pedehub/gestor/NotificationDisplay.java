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
    /** Canonical 1-to-1 sound resource basename per event. Two events share a channel iff they share this exact resource. */
    static String resolveToneResourceNameForEvent(String eventType) {
        if (eventType == null) return "alert_chime";
        switch (eventType) {
            case "order.created": return "new_order";
            case "courier.arrived_at_store": return "tone_courier_arrived";
            case "order.canceled": return "tone_order_canceled";
            case "order.ready": return "tone_order_ready";
            case "order.acceptance_delayed": return "tone_order_acceptance_delayed";
            case "order.preparation_delayed": return "tone_order_preparation_delayed";
            case "courier.waiting_pickup_delayed": return "tone_courier_waiting_delayed";
            case "integration.degraded": return "tone_integration_degraded";
            case "integration.recovered": return "tone_integration_recovered";
            case "printing.job_failed": return "tone_printing_failed";
            case "inventory.low_stock":
            case "inventory.out_of_stock":
            case "inventory.negative_stock":
            case "inventory.production_needed":
            case "pricing.margin_below_target":
            case "pricing.negative_contribution": return "tone_inventory_alert";
            default: return "alert_chime";
        }
    }

    static String resolveToneGroupForEvent(String eventType) {
        String res = resolveToneResourceNameForEvent(eventType);
        if ("new_order".equals(res)) return "new_order";
        if ("alert_chime".equals(res)) return "alerts";
        return res.startsWith("tone_") ? res.substring(5) : res;
    }

    static String resolveNotificationChannelId(String eventType, boolean sound, boolean vibrate) {
        String vib = vibrate ? "vibrate" : "quiet";
        if (!sound) return "orders_silent_" + vib;
        return "orders_" + resolveToneGroupForEvent(eventType) + "_sound_" + vib;
    }

    static String resolveNotificationChannelId(boolean sound, boolean vibrate) {
        return resolveNotificationChannelId("order.created", sound, vibrate);
    }

    static String[] legacySoundChannelIds(String eventType, boolean vibrate) {
        String vib = vibrate ? "vibrate" : "quiet";
        if ("order.acceptance_delayed".equals(eventType)
            || "order.preparation_delayed".equals(eventType)
            || "courier.waiting_pickup_delayed".equals(eventType)) {
            return new String[] {
                "orders_delayed_sound_" + vib,
                "orders_alerts_sound_" + vib,
                "orders_sound_" + vib + "_v2",
                "orders_sound_" + vib
            };
        }
        if ("integration.degraded".equals(eventType) || "printing.job_failed".equals(eventType)) {
            return new String[] {
                "orders_degraded_sound_" + vib,
                "orders_alerts_sound_" + vib,
                "orders_sound_" + vib + "_v2",
                "orders_sound_" + vib
            };
        }
        return new String[] {
            "orders_alerts_sound_" + vib,
            "orders_sound_" + vib + "_v2",
            "orders_sound_" + vib
        };
    }

    static String[] legacySoundChannelIds(boolean vibrate) {
        return legacySoundChannelIds(null, vibrate);
    }

    static long backgroundVoiceDelayMs(String eventType, boolean afterTone) {
        if (!afterTone) return 0L;
        return "order.created".equals(eventType) ? 4_300L : 900L;
    }

    /** Preserves user block (0), mute (sound == null -> <= LOW), and lowered importance (never elevates above legacy). */
    static int resolveEffectiveChannelImportance(int legacyImportance, boolean legacyHasSound, int defaultImportance) {
        if (legacyImportance <= 0) return 0; // IMPORTANCE_NONE: preserve user block
        int capped = Math.min(defaultImportance, legacyImportance);
        if (!legacyHasSound) return Math.min(capped, 2); // IMPORTANCE_LOW: preserve user mute
        return capped;
    }

    /** Returns true when the legacy channel uses a user-selected system/custom sound rather than our app's own res/raw URI. */
    static boolean shouldPreserveLegacyCustomSound(String legacySoundUri, String packageName) {
        if (legacySoundUri == null || legacySoundUri.isEmpty()) return false;
        if (packageName == null || packageName.isEmpty()) return true;
        return !legacySoundUri.startsWith("android.resource://" + packageName + "/");
    }

    static boolean resolveEffectiveVibration(boolean legacyExists, boolean legacyShouldVibrate, boolean defaultVibrate) {
        if (legacyExists && !legacyShouldVibrate) return false;
        return defaultVibrate;
    }

    static String resolveVoiceResourceNameForEvent(String eventType) {
        return resolveVoiceResourceNameForEvent(eventType, null);
    }

    static String resolveVoiceResourceNameForEvent(String eventType, String paymentCondition) {
        if ("order.created".equals(eventType)) return "merchant_audio_new_order";
        if ("order.acceptance_delayed".equals(eventType)) return "merchant_audio_new_order_need_confirm";
        // Só reproduz o MP3 dedicado de pagamento online quando houver confirmação autoritativa (nunca infere por origem).
        if ("courier.arrived_at_store".equals(eventType)) {
            return "online_paid".equals(paymentCondition)
                ? "merchant_audio_courier_arrived_online_payment"
                : null;
        }
        return null;
    }
}

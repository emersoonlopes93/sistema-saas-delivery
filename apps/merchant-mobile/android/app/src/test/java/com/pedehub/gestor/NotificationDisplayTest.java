package com.pedehub.gestor;

import static org.junit.Assert.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class NotificationDisplayTest {
    private static class EventClaim implements NotificationDisplay.Claim {
        boolean seen;
        public boolean acquire() {if(seen)return false;seen=true;return true;}
        public void release() {seen=false;}
    }
    @Test public void deniedPermissionLeavesEventForForegroundPolling() throws Exception {
        EventClaim event=new EventClaim();
        assertFalse(NotificationDisplay.post(()->false,event,()->fail("Android display must not run")));
        assertTrue("foreground polling may alert",event.acquire());
        assertFalse("polling is still deduplicated",event.acquire());
    }
    @Test public void revokedPermissionDuringNotifyReleasesOnlyThisClaim() throws Exception {
        EventClaim event=new EventClaim();AtomicBoolean permission=new AtomicBoolean(true);
        assertFalse(NotificationDisplay.post(permission::get,event,()->permission.set(false)));
        assertTrue("foreground fallback survives revoked permission",event.acquire());
    }
    @Test public void successfulDisplayRemainsDeduplicatedAcrossPushAndPolling() throws Exception {
        EventClaim event=new EventClaim();AtomicInteger displays=new AtomicInteger();
        assertTrue(NotificationDisplay.post(()->true,event,displays::incrementAndGet));
        assertFalse(NotificationDisplay.post(()->true,event,displays::incrementAndGet));
        assertFalse(NotificationDisplay.post(()->false,event,displays::incrementAndGet));
        assertFalse(event.acquire());assertEquals(1,displays.get());
    }
    @Test public void failedNotifyReleasesClaimForForegroundFallback() throws Exception {
        EventClaim event=new EventClaim();
        assertFalse(NotificationDisplay.post(()->true,event,()->{throw new SecurityException("permission revoked");}));
        assertTrue(event.acquire());
    }
    @Test public void soundNotificationChannelsRouteByEventAndPreserveLegacyMuteOrBlock() {
        assertEquals("orders_new_order_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("order.created", true, true));
        assertEquals("orders_new_order_sound_quiet", NotificationDisplay.resolveNotificationChannelId("order.created", true, false));
        assertEquals("orders_courier_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("courier.arrived_at_store", true, true));
        assertEquals("orders_canceled_sound_quiet", NotificationDisplay.resolveNotificationChannelId("order.canceled", true, false));
        assertEquals("orders_ready_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("order.ready", true, true));
        assertEquals("orders_delayed_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("order.acceptance_delayed", true, true));
        assertEquals("orders_degraded_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("integration.degraded", true, true));
        assertEquals("orders_recovered_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("integration.recovered", true, true));
        assertEquals("orders_inventory_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("inventory.out_of_stock", true, true));
        assertEquals("orders_silent_vibrate", NotificationDisplay.resolveNotificationChannelId("order.created", false, true));
        assertEquals("orders_silent_quiet", NotificationDisplay.resolveNotificationChannelId("order.ready", false, false));

        assertEquals(4_300L, NotificationDisplay.backgroundVoiceDelayMs("order.created", true));
        assertEquals(900L, NotificationDisplay.backgroundVoiceDelayMs("courier.arrived_at_store", true));
        assertEquals(0L, NotificationDisplay.backgroundVoiceDelayMs("order.created", false));

        // Never elevate lowered importance (LOW=2, DEFAULT=3) or re-enable muted/blocked legacy channels
        assertEquals(0, NotificationDisplay.resolveEffectiveChannelImportance(0, true, 4));
        assertEquals(2, NotificationDisplay.resolveEffectiveChannelImportance(4, false, 4));
        assertEquals(2, NotificationDisplay.resolveEffectiveChannelImportance(2, true, 4));
        assertEquals(3, NotificationDisplay.resolveEffectiveChannelImportance(3, true, 4));
        assertEquals(4, NotificationDisplay.resolveEffectiveChannelImportance(4, true, 4));

        // Preserve user-selected custom ringtone URI vs app's own res/raw URI
        assertTrue(NotificationDisplay.shouldPreserveLegacyCustomSound("content://media/internal/audio/media/42", "com.pedehub.gestor"));
        assertFalse(NotificationDisplay.shouldPreserveLegacyCustomSound("android.resource://com.pedehub.gestor/2131689472", "com.pedehub.gestor"));

        // Preserve user-disabled vibration
        assertFalse(NotificationDisplay.resolveEffectiveVibration(true, false, true));
        assertTrue(NotificationDisplay.resolveEffectiveVibration(true, true, true));
    }
}

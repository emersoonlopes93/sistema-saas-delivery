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
        assertEquals("orders_alerts_sound_vibrate", NotificationDisplay.resolveNotificationChannelId("courier.arrived_at_store", true, true));
        assertEquals("orders_alerts_sound_quiet", NotificationDisplay.resolveNotificationChannelId("order.canceled", true, false));
        assertEquals("orders_silent_vibrate", NotificationDisplay.resolveNotificationChannelId("order.created", false, true));
        assertEquals("orders_silent_quiet", NotificationDisplay.resolveNotificationChannelId("order.ready", false, false));

        assertEquals(4_300L, NotificationDisplay.backgroundVoiceDelayMs("order.created", true));
        assertEquals(900L, NotificationDisplay.backgroundVoiceDelayMs("courier.arrived_at_store", true));
        assertEquals(0L, NotificationDisplay.backgroundVoiceDelayMs("order.created", false));

        assertEquals(0, NotificationDisplay.resolveEffectiveChannelImportance(0, true, 4));
        assertEquals(2, NotificationDisplay.resolveEffectiveChannelImportance(4, false, 4));
        assertEquals(4, NotificationDisplay.resolveEffectiveChannelImportance(4, true, 4));
    }
}

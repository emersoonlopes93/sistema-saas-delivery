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
    @Test public void soundNotificationChannelsUseVersionedIdsForUpdatedRawAudio() {
        assertEquals("orders_sound_vibrate_v2", NotificationDisplay.resolveNotificationChannelId(true, true));
        assertEquals("orders_sound_quiet_v2", NotificationDisplay.resolveNotificationChannelId(true, false));
        assertEquals("orders_silent_vibrate", NotificationDisplay.resolveNotificationChannelId(false, true));
        assertEquals("orders_silent_quiet", NotificationDisplay.resolveNotificationChannelId(false, false));
    }
}

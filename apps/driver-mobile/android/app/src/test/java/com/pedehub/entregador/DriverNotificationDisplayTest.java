package com.pedehub.entregador;

import static org.junit.Assert.*;
import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class DriverNotificationDisplayTest {
    @Test
    public void deduplicatesAndUsesGenericLockScreenTextWithoutPii() {
        Map<String, String> data = new HashMap<>();
        data.put("eventId", "evt-1001");
        data.put("installationId", "inst-1");
        assertTrue(DriverNotificationDisplay.shouldDisplay(data));
        assertFalse("evento repetido deve ser deduplicado", DriverNotificationDisplay.shouldDisplay(data));
        assertFalse(DriverNotificationDisplay.genericBody().contains("Rua"));
        assertFalse(DriverNotificationDisplay.genericBody().contains("R$"));
    }
}

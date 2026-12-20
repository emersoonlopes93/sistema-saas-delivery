package com.pedehub.entregador;

import static org.junit.Assert.*;
import org.junit.Test;

public class DriverLocationCoordinatorTest {
    private DriverLocationCoordinator.Context validCtx() {
        return new DriverLocationCoordinator.Context(
                "https://api2.kigula.dpdns.org/api",
                "jwt-token",
                "11111111-1111-4111-8111-111111111111",
                "22222222-2222-4222-8222-222222222222",
                "33333333-3333-4333-8333-333333333333",
                4L,
                "44444444-4444-4444-8444-444444444444",
                2,
                20);
    }

    @Test
    public void rejectsInsecureApiOrInvalidContext() {
        DriverLocationCoordinator c = new DriverLocationCoordinator();
        assertFalse(c.start(new DriverLocationCoordinator.Context(
                "http://insecure.local", "t", "a", "b", "s", 1L, "o", 1, 20)));
        assertFalse(c.isRunning());
        // Par inconsistente: orderId informado com assignmentVersion = 0
        assertFalse(c.start(new DriverLocationCoordinator.Context(
                "https://api2.kigula.dpdns.org/api", "t", "a", "b", "s", 1L, "o", 0, 20)));
        assertFalse(c.isRunning());
    }

    @Test
    public void supportsContinuousTrackingWithoutActiveOrder() {
        DriverLocationCoordinator c = new DriverLocationCoordinator();
        DriverLocationCoordinator.Context idleCtx = new DriverLocationCoordinator.Context(
                "https://api2.kigula.dpdns.org/api",
                "jwt-token",
                "11111111-1111-4111-8111-111111111111",
                "22222222-2222-4222-8222-222222222222",
                "33333333-3333-4333-8333-333333333333",
                1L,
                null,
                0,
                20);
        assertFalse(idleCtx.hasOrder());
        assertTrue(c.start(idleCtx));
        assertTrue(c.isRunning());
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SEND,
                c.evaluateSample(-23.55, -46.63, 15f, 1000L, 1000L));
    }

    @Test
    public void enforcesThrottlingCoordinatesAndImmediateStopOn401_403_409() {
        DriverLocationCoordinator c = new DriverLocationCoordinator();
        assertTrue(c.start(validCtx()));
        assertTrue(c.isRunning());

        // Coordenadas inválidas são descartadas
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SKIP_INVALID_COORDS,
                c.evaluateSample(95.0, -46.6, 10f, 1000L, 1000L));

        // Primeira amostra válida é enviada
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SEND,
                c.evaluateSample(-23.55, -46.63, 12f, 1000L, 1000L));
        c.markSent(1000L, 1000L);

        // Antes de 20s é throttled (não enfileira)
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SKIP_THROTTLED,
                c.evaluateSample(-23.55, -46.63, 12f, 5000L, 5000L));

        // Após 20s pode enviar novamente
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SEND,
                c.evaluateSample(-23.56, -46.64, 10f, 25000L, 25000L));

        // Erro transitório (503 / 429) não encerra coleta
        assertFalse(c.handleHttpResponse(503, false));
        assertTrue(c.isRunning());

        // 409 / 401 / 403 encerram imediatamente
        assertTrue(c.handleHttpResponse(409, true));
        assertFalse(c.isRunning());
        assertEquals(
                DriverLocationCoordinator.DispatchDecision.SKIP_NOT_RUNNING,
                c.evaluateSample(-23.56, -46.64, 10f, 50000L, 50000L));
    }
}

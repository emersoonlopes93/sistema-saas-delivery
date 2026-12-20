package com.pedehub.entregador;
import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class DriverAuthSessionLockTest {
    @Test public void refreshOwnersAreSerializedAcrossThreads() throws Exception {
        assertTrue(DriverAuthSessionLock.acquire(100));
        try {
            AtomicBoolean concurrent = new AtomicBoolean(true);
            Thread other = new Thread(() -> {
                try { concurrent.set(DriverAuthSessionLock.acquire(10)); }
                catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                if (concurrent.get()) DriverAuthSessionLock.release();
            });
            other.start(); other.join();
            assertFalse(concurrent.get());
        } finally { DriverAuthSessionLock.release(); }
        assertTrue(DriverAuthSessionLock.acquire(100));
        DriverAuthSessionLock.release();
    }
}

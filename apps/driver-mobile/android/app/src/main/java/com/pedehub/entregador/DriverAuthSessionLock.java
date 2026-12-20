package com.pedehub.entregador;

import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/** The Supabase JS SDK and native location service share this lock for rotating refresh tokens. */
final class DriverAuthSessionLock {
    private static final Semaphore LOCK = new Semaphore(1, true);
    static boolean acquire(long timeoutMs) throws InterruptedException {
        return LOCK.tryAcquire(Math.max(0, timeoutMs), TimeUnit.MILLISECONDS);
    }
    static void release() { LOCK.release(); }
}

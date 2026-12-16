package com.pedehub.gestor;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

/**
 * Process-wide coordinator for PrintForegroundService worker exclusivity (R04).
 * Survives Android Service destruction/recreation, invalidates queued STARTs on STOP/destroy/logout,
 * and guarantees at most one live worker thread produces operational effects at any time.
 */
final class PrintServiceCoordinator {
    static final PrintServiceCoordinator INSTANCE = new PrintServiceCoordinator(3000L);

    interface RunBody {
        void run(ManagedRun run);
    }

    interface StartCallbacks {
        void onQueued(boolean waitingPrevious);
        void onStarted(ManagedRun run);
        void onStoppingPendingTimeout();
    }

    static final class ManagedRun {
        final long runId;
        final long generation;
        final long startTicket;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final Object wakeLock = new Object();
        volatile boolean wakeRequested = false;
        volatile Runnable cancelHook;
        volatile Thread thread;

        ManagedRun(long runId, long generation, long startTicket) {
            this.runId = runId;
            this.generation = generation;
            this.startTicket = startTicket;
        }

        void setCancelHook(Runnable hook) {
            this.cancelHook = hook;
            if (cancelled.get() && hook != null) {
                try {
                    hook.run();
                } catch (Throwable ignored) {
                }
            }
        }

        void cancel() {
            cancelled.set(true);
            wake();
            Runnable hook = cancelHook;
            if (hook != null) {
                try {
                    hook.run();
                } catch (Throwable ignored) {
                }
            }
        }

        void wake() {
            synchronized (wakeLock) {
                wakeRequested = true;
                wakeLock.notifyAll();
            }
        }

        boolean isCancelled() {
            return cancelled.get();
        }
    }

    private final long joinTimeoutMs;
    private final ExecutorService executor;
    private final Object lock = new Object();
    private final AtomicLong commandEpoch = new AtomicLong(0L);
    private final AtomicLong runSeq = new AtomicLong(0L);
    private ManagedRun activeRun = null;

    PrintServiceCoordinator(long joinTimeoutMs) {
        this.joinTimeoutMs = Math.max(10L, joinTimeoutMs);
        this.executor = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "PedeHubPrintCoordinator");
            t.setDaemon(true);
            return t;
        });
    }

    void requestStart(
        long expectedGeneration,
        LongSupplier currentGenerationSupplier,
        RunBody body,
        StartCallbacks callbacks
    ) {
        final long ticket;
        final boolean waitingPrev;
        synchronized (lock) {
            if (activeRun != null
                && !activeRun.isCancelled()
                && activeRun.generation == expectedGeneration
                && activeRun.thread != null
                && activeRun.thread.isAlive()) {
                activeRun.wake();
                return;
            }
            ticket = commandEpoch.incrementAndGet();
            if (activeRun != null) {
                activeRun.cancel();
            }
            waitingPrev = activeRun != null && activeRun.thread != null && activeRun.thread.isAlive();
        }

        if (callbacks != null) {
            callbacks.onQueued(waitingPrev);
        }

        executor.execute(() -> {
            if (commandEpoch.get() != ticket || currentGenerationSupplier.getAsLong() != expectedGeneration) {
                return;
            }

            ManagedRun prev;
            synchronized (lock) {
                prev = activeRun;
            }

            if (prev != null && prev.thread != null && prev.thread.isAlive()) {
                prev.cancel();
                try {
                    prev.thread.join(joinTimeoutMs);
                } catch (InterruptedException ignored) {
                }
                if (prev.thread.isAlive()) {
                    // Keep prev tracked in activeRun so subsequent starts/recreations still cannot overlap it.
                    if (commandEpoch.get() == ticket && callbacks != null) {
                        callbacks.onStoppingPendingTimeout();
                    }
                    return;
                }
            }

            if (commandEpoch.get() != ticket || currentGenerationSupplier.getAsLong() != expectedGeneration) {
                return;
            }

            ManagedRun nextRun = new ManagedRun(runSeq.incrementAndGet(), expectedGeneration, ticket);
            Thread workerThread = new Thread(() -> {
                try {
                    body.run(nextRun);
                } finally {
                    onRunExited(nextRun);
                }
            }, "PedeHubPrintWorker-" + nextRun.runId);
            nextRun.thread = workerThread;

            synchronized (lock) {
                if (commandEpoch.get() != ticket || currentGenerationSupplier.getAsLong() != expectedGeneration) {
                    nextRun.cancel();
                    return;
                }
                activeRun = nextRun;
            }

            if (callbacks != null) {
                callbacks.onStarted(nextRun);
            }
            workerThread.start();
        });
    }

    void requestWake() {
        synchronized (lock) {
            if (activeRun != null && !activeRun.isCancelled()) {
                activeRun.wake();
            }
        }
    }

    void requestStop() {
        synchronized (lock) {
            commandEpoch.incrementAndGet();
            if (activeRun != null) {
                activeRun.cancel();
            }
        }
    }

    void onServiceDestroyed() {
        synchronized (lock) {
            commandEpoch.incrementAndGet();
            if (activeRun != null) {
                activeRun.cancel();
            }
        }
    }

    boolean isCurrent(ManagedRun run) {
        synchronized (lock) {
            return run != null && activeRun == run && !run.isCancelled();
        }
    }

    boolean finishRunIfCurrent(ManagedRun run, Runnable onCurrent) {
        synchronized (lock) {
            if (run == null || activeRun != run) {
                return false;
            }
            run.cancel();
            if (onCurrent != null) {
                onCurrent.run();
            }
            return true;
        }
    }

    private void onRunExited(ManagedRun run) {
        synchronized (lock) {
            if (activeRun == run) {
                activeRun = null;
            }
        }
    }

    void shutdownForTests() {
        requestStop();
        executor.shutdownNow();
    }
}

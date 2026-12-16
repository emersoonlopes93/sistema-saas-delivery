package com.pedehub.gestor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;

/**
 * Deterministic concurrency tests for process-wide PrintServiceCoordinator (R04).
 */
public class PrintServiceCoordinatorTest {

    @Test
    public void stopWhileStartQueuedPreventsNewWorkerFromLaunching() throws Exception {
        PrintServiceCoordinator coord = new PrintServiceCoordinator(500L);
        try {
            AtomicLong gen = new AtomicLong(1L);
            CountDownLatch run1Started = new CountDownLatch(1);
            CountDownLatch releaseRun1 = new CountDownLatch(1);
            AtomicInteger run2StartedCount = new AtomicInteger(0);

            coord.requestStart(1L, gen::get, run -> {
                run1Started.countDown();
                try {
                    releaseRun1.await(2, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                }
            }, null);

            assertTrue("Run 1 must start", run1Started.await(2, TimeUnit.SECONDS));

            // Queue START for gen 2 while run 1 is still alive (coordinator thread will block in join)
            gen.set(2L);
            CountDownLatch start2Queued = new CountDownLatch(1);
            coord.requestStart(2L, gen::get, run -> run2StartedCount.incrementAndGet(), new PrintServiceCoordinator.StartCallbacks() {
                @Override public void onQueued(boolean waitingPrevious) { start2Queued.countDown(); }
                @Override public void onStarted(PrintServiceCoordinator.ManagedRun run) {}
                @Override public void onStoppingPendingTimeout() {}
            });
            assertTrue(start2Queued.await(2, TimeUnit.SECONDS));

            // Issue STOP while START #2 is queued/waiting on run 1, then release run 1
            coord.requestStop();
            releaseRun1.countDown();

            Thread.sleep(150L);
            assertEquals("Queued START must be irreversibly invalidated by STOP", 0, run2StartedCount.get());
        } finally {
            coord.shutdownForTests();
        }
    }

    @Test
    public void serviceDestroyedAndRecreatedWhileOldWorkerBlockedInIoNeverOverlaps() throws Exception {
        PrintServiceCoordinator coord = new PrintServiceCoordinator(1500L);
        try {
            AtomicLong gen = new AtomicLong(1L);
            CountDownLatch run1InIo = new CountDownLatch(1);
            CountDownLatch releaseRun1 = new CountDownLatch(1);
            AtomicInteger concurrentActive = new AtomicInteger(0);
            AtomicInteger maxConcurrent = new AtomicInteger(0);
            CountDownLatch run2Started = new CountDownLatch(1);

            // Simulate Service instance #1 starting run 1 blocked in HTTP/BT I/O
            coord.requestStart(1L, gen::get, run -> {
                int c = concurrentActive.incrementAndGet();
                maxConcurrent.accumulateAndGet(c, Math::max);
                run.setCancelHook(releaseRun1::countDown);
                run1InIo.countDown();
                try {
                    releaseRun1.await(2, TimeUnit.SECONDS);
                    // Simulate brief unwind after socket/HTTP cancel
                    Thread.sleep(80L);
                } catch (InterruptedException ignored) {
                } finally {
                    concurrentActive.decrementAndGet();
                }
            }, null);

            assertTrue(run1InIo.await(2, TimeUnit.SECONDS));

            // Simulate Service #1 onDestroy() followed immediately by Service #2 onStartCommand()
            coord.onServiceDestroyed();
            coord.requestStart(1L, gen::get, run -> {
                int c = concurrentActive.incrementAndGet();
                maxConcurrent.accumulateAndGet(c, Math::max);
                run2Started.countDown();
                concurrentActive.decrementAndGet();
            }, null);

            assertTrue("Recreated service must start run 2 after run 1 exits", run2Started.await(2, TimeUnit.SECONDS));
            assertEquals("Workers must never overlap across Service recreation", 1, maxConcurrent.get());
        } finally {
            coord.shutdownForTests();
        }
    }

    @Test
    public void oldWorkerExceedingShutdownTimeoutBlocksNewWorkerWithStoppingPending() throws Exception {
        PrintServiceCoordinator coord = new PrintServiceCoordinator(120L);
        try {
            AtomicLong gen = new AtomicLong(1L);
            CountDownLatch run1Started = new CountDownLatch(1);
            CountDownLatch releaseRun1 = new CountDownLatch(1);
            CountDownLatch timeoutSignaled = new CountDownLatch(1);
            AtomicInteger run2StartedCount = new AtomicInteger(0);

            // Run 1 ignores cancellation until releaseRun1 (simulates stuck kernel I/O)
            coord.requestStart(1L, gen::get, run -> {
                run1Started.countDown();
                try {
                    releaseRun1.await(2, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                }
            }, null);
            assertTrue(run1Started.await(2, TimeUnit.SECONDS));

            // Service destroyed and recreated while run 1 exceeds join timeout
            coord.onServiceDestroyed();
            coord.requestStart(1L, gen::get, run -> run2StartedCount.incrementAndGet(), new PrintServiceCoordinator.StartCallbacks() {
                @Override public void onQueued(boolean waitingPrevious) {}
                @Override public void onStarted(PrintServiceCoordinator.ManagedRun run) {}
                @Override public void onStoppingPendingTimeout() { timeoutSignaled.countDown(); }
            });

            assertTrue("Coordinator must report stopping_pending timeout", timeoutSignaled.await(2, TimeUnit.SECONDS));
            assertEquals("New worker must NOT start while old worker is still alive", 0, run2StartedCount.get());
            releaseRun1.countDown();
        } finally {
            coord.shutdownForTests();
        }
    }

    @Test
    public void lateCallbackFromOldRunDoesNotInterfereWithNewRun() throws Exception {
        PrintServiceCoordinator coord = new PrintServiceCoordinator(1000L);
        try {
            AtomicLong gen = new AtomicLong(1L);
            AtomicReference<PrintServiceCoordinator.ManagedRun> run1Ref = new AtomicReference<>();
            AtomicReference<PrintServiceCoordinator.ManagedRun> run2Ref = new AtomicReference<>();
            CountDownLatch run1Started = new CountDownLatch(1);
            CountDownLatch run1CanExit = new CountDownLatch(1);
            CountDownLatch run2Started = new CountDownLatch(1);
            CountDownLatch run2Done = new CountDownLatch(1);

            coord.requestStart(1L, gen::get, run -> {
                run1Ref.set(run);
                run.setCancelHook(run1CanExit::countDown);
                run1Started.countDown();
                try {
                    run1CanExit.await(2, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                }
            }, null);
            assertTrue(run1Started.await(2, TimeUnit.SECONDS));

            gen.set(2L);
            coord.requestStart(2L, gen::get, run -> {
                run2Ref.set(run);
                run2Started.countDown();
                try {
                    run2Done.await(2, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                }
            }, null);
            assertTrue(run2Started.await(2, TimeUnit.SECONDS));

            // Late callback from run 1 tries to finish/mutate state while run 2 is active
            AtomicBoolean oldCallbackRan = new AtomicBoolean(false);
            boolean oldFinished = coord.finishRunIfCurrent(run1Ref.get(), () -> oldCallbackRan.set(true));

            assertFalse("Stale run must not be considered current", coord.isCurrent(run1Ref.get()));
            assertFalse("Stale finishRunIfCurrent must be rejected", oldFinished);
            assertFalse("Stale callback must not execute", oldCallbackRan.get());
            assertTrue("Run 2 must remain active and unaffected", coord.isCurrent(run2Ref.get()));

            run2Done.countDown();
        } finally {
            coord.shutdownForTests();
        }
    }
}

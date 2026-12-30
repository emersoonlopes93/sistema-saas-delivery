package com.pedehub.gestor;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class BackgroundVoiceQueueTest {
    @Test
    public void burstEventsPlaySequentiallyWithoutCancelingFirst() {
        BackgroundVoiceQueue<String> queue = new BackgroundVoiceQueue<>();

        BackgroundVoiceQueue.Entry<String> first = queue.enqueue("ev-1", "Novo pedido");
        assertNotNull(first);
        assertEquals("ev-1", first.eventId);
        assertTrue(queue.isPlaying());
        assertEquals(0, queue.queuedCount());

        // Second distinct event in burst must queue instead of canceling first.
        BackgroundVoiceQueue.Entry<String> second = queue.enqueue("ev-2", "Entregador chegou");
        assertNull(second);
        assertTrue(queue.isEpochValid(first.contextEpoch));
        assertEquals(1, queue.queuedCount());

        // Duplicate eventId is ignored.
        assertNull(queue.enqueue("ev-2", "Entregador chegou"));
        assertEquals(1, queue.queuedCount());

        BackgroundVoiceQueue.Entry<String> next = queue.completeAndNext(first.eventId, first.contextEpoch);
        assertNotNull(next);
        assertEquals("ev-2", next.eventId);
        assertEquals(0, queue.queuedCount());

        assertNull(queue.completeAndNext(next.eventId, next.contextEpoch));
        assertFalse(queue.isPlaying());
    }

    @Test
    public void cancelAllInvalidatesEpochAndClearsPendingQueue() {
        BackgroundVoiceQueue<String> queue = new BackgroundVoiceQueue<>();
        BackgroundVoiceQueue.Entry<String> first = queue.enqueue("ev-1", "Novo pedido");
        assertNotNull(first);
        queue.enqueue("ev-2", "Pedido pronto");
        queue.enqueue("ev-3", "Cancelamento");
        assertEquals(2, queue.queuedCount());

        queue.cancelAll();
        assertFalse(queue.isEpochValid(first.contextEpoch));
        assertFalse(queue.isPlaying());
        assertEquals(0, queue.queuedCount());
        assertNull(queue.completeAndNext(first.eventId, first.contextEpoch));
    }

    @Test
    public void enforcesMaxQueueCapacitySafely() {
        BackgroundVoiceQueue<String> queue = new BackgroundVoiceQueue<>();
        assertNotNull(queue.enqueue("ev-0", "0"));
        for (int i = 1; i <= BackgroundVoiceQueue.MAX_QUEUE_SIZE; i++) {
            assertNull(queue.enqueue("ev-" + i, String.valueOf(i)));
        }
        assertEquals(BackgroundVoiceQueue.MAX_QUEUE_SIZE, queue.queuedCount());
        // Overflow is dropped safely without disturbing queued alerts.
        assertNull(queue.enqueue("ev-overflow", "overflow"));
        assertEquals(BackgroundVoiceQueue.MAX_QUEUE_SIZE, queue.queuedCount());
    }

    @Test
    public void duplicateCompletionAfterSpeakFailureDoesNotSkipNextAlert() {
        BackgroundVoiceQueue<String> queue = new BackgroundVoiceQueue<>();
        BackgroundVoiceQueue.Entry<String> first = queue.enqueue("ev-1", "Novo pedido");
        assertNotNull(first);
        assertNull(queue.enqueue("ev-2", "Entregador chegou"));
        assertNull(queue.enqueue("ev-3", "Pedido pronto"));

        // First fails / watchdog fires -> advances strictly to ev-2.
        BackgroundVoiceQueue.Entry<String> next = queue.completeAndNext(first.eventId, first.contextEpoch);
        assertNotNull(next);
        assertEquals("ev-2", next.eventId);

        // Late duplicate completion of ev-1 must NOT advance past ev-2.
        assertNull(queue.completeAndNext(first.eventId, first.contextEpoch));
        assertTrue(queue.isPlaying());
        assertEquals(1, queue.queuedCount());

        // Completing ev-2 advances to ev-3.
        BackgroundVoiceQueue.Entry<String> third = queue.completeAndNext(next.eventId, next.contextEpoch);
        assertNotNull(third);
        assertEquals("ev-3", third.eventId);
    }

    @Test
    public void distinguishesStartedQueuedDedupedAndFullOnBurstOfTenPlusEventsAndPauseRecovery() {
        BackgroundVoiceQueue<String> queue = new BackgroundVoiceQueue<>();

        BackgroundVoiceQueue.EnqueueResult<String> r0 = queue.enqueueWithResult("ev-0", "0");
        assertEquals(BackgroundVoiceQueue.EnqueueStatus.STARTED, r0.status);
        assertNotNull(r0.entry);

        // Duplicate of active event
        BackgroundVoiceQueue.EnqueueResult<String> dup = queue.enqueueWithResult("ev-0", "0");
        assertEquals(BackgroundVoiceQueue.EnqueueStatus.DEDUPED, dup.status);

        // Fill all 8 pending slots (items 1..8 -> QUEUED)
        for (int i = 1; i <= BackgroundVoiceQueue.MAX_QUEUE_SIZE; i++) {
            BackgroundVoiceQueue.EnqueueResult<String> ri = queue.enqueueWithResult("ev-" + i, String.valueOf(i));
            assertEquals(BackgroundVoiceQueue.EnqueueStatus.QUEUED, ri.status);
            assertNull(ri.entry);
        }

        // Items 9 and 10 (10th and 11th simultaneous events) must report FULL so caller releases claim!
        assertEquals(BackgroundVoiceQueue.EnqueueStatus.FULL, queue.enqueueWithResult("ev-9", "9").status);
        assertEquals(BackgroundVoiceQueue.EnqueueStatus.FULL, queue.enqueueWithResult("ev-10", "10").status);

        // Pause cancels queue and returns ONLY unplayed pending IDs (ev-1..ev-8), NOT ev-0 which already started
        java.util.List<String> unplayed = queue.cancelAllAndCollectPending();
        assertEquals(BackgroundVoiceQueue.MAX_QUEUE_SIZE, unplayed.size());
        assertFalse(unplayed.contains("ev-0"));
        assertTrue(unplayed.contains("ev-1"));
        assertTrue(unplayed.contains("ev-8"));

        // Re-entering foreground starts a fresh epoch; late completion of ev-0 must NOT touch new active item
        BackgroundVoiceQueue.EnqueueResult<String> resumed = queue.enqueueWithResult("ev-1", "1");
        assertEquals(BackgroundVoiceQueue.EnqueueStatus.STARTED, resumed.status);
        assertNull(queue.completeAndNext("ev-0", r0.entry.contextEpoch));
        assertTrue(queue.isPlaying());
    }
}

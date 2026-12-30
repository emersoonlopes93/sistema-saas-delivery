package com.pedehub.gestor;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.Set;

/**
 * Bounded FIFO queue for background operational voice alerts.
 * Separates context/security cancellation (contextEpoch) from burst event serialization,
 * so back-to-back events play sequentially without canceling each other.
 */
final class BackgroundVoiceQueue<T> {
    static final int MAX_QUEUE_SIZE = 8;

    static final class Entry<T> {
        final String eventId;
        final long contextEpoch;
        final T payload;

        Entry(String eventId, long contextEpoch, T payload) {
            this.eventId = eventId;
            this.contextEpoch = contextEpoch;
            this.payload = payload;
        }
    }

    private final Deque<Entry<T>> pending = new ArrayDeque<>();
    private final Set<String> activeOrQueuedIds = new HashSet<>();
    private Entry<T> current;
    private long contextEpoch;

    synchronized long currentEpoch() {
        return contextEpoch;
    }

    synchronized boolean isEpochValid(long capturedEpoch) {
        return contextEpoch == capturedEpoch;
    }

    enum EnqueueStatus {
        STARTED,
        QUEUED,
        DEDUPED,
        FULL
    }

    static final class EnqueueResult<T> {
        final EnqueueStatus status;
        final Entry<T> entry;

        EnqueueResult(EnqueueStatus status, Entry<T> entry) {
            this.status = status;
            this.entry = entry;
        }
    }

    /** Enqueues an alert distinguishing STARTED, QUEUED, DEDUPED, and FULL (overflow). */
    synchronized EnqueueResult<T> enqueueWithResult(String eventId, T payload) {
        if (eventId == null || eventId.isEmpty() || activeOrQueuedIds.contains(eventId)) {
            return new EnqueueResult<>(EnqueueStatus.DEDUPED, null);
        }
        if (pending.size() >= MAX_QUEUE_SIZE) {
            return new EnqueueResult<>(EnqueueStatus.FULL, null);
        }
        Entry<T> entry = new Entry<>(eventId, contextEpoch, payload);
        activeOrQueuedIds.add(eventId);
        if (current == null) {
            current = entry;
            return new EnqueueResult<>(EnqueueStatus.STARTED, entry);
        }
        pending.addLast(entry);
        return new EnqueueResult<>(EnqueueStatus.QUEUED, null);
    }

    /** Enqueues a voice alert without invalidating already queued/playing events. Returns item to start immediately, or null if queued/deduped/full. */
    synchronized Entry<T> enqueue(String eventId, T payload) {
        EnqueueResult<T> res = enqueueWithResult(eventId, payload);
        return res.status == EnqueueStatus.STARTED ? res.entry : null;
    }

    /** Completes the active alert and returns the next queued alert to start, or null if idle. */
    synchronized Entry<T> completeAndNext(String eventId, long entryEpoch) {
        if (current != null && current.eventId.equals(eventId) && current.contextEpoch == entryEpoch) {
            activeOrQueuedIds.remove(eventId);
            current = null;
        }
        if (current != null) {
            return null;
        }
        while (!pending.isEmpty()) {
            Entry<T> next = pending.removeFirst();
            if (next.contextEpoch == contextEpoch) {
                current = next;
                return next;
            }
            activeOrQueuedIds.remove(next.eventId);
        }
        return null;
    }

    /** Invalidates the active context (logout, store switch, revoked binding, token rotation) and returns unplayed pending event IDs. */
    synchronized java.util.List<String> cancelAllAndCollectPending() {
        contextEpoch++;
        java.util.List<String> unplayed = new java.util.ArrayList<>(pending.size());
        for (Entry<T> item : pending) {
            unplayed.add(item.eventId);
        }
        pending.clear();
        activeOrQueuedIds.clear();
        current = null;
        return unplayed;
    }

    /** Invalidates the active context (logout, store switch, revoked binding, token rotation) and clears all pending alerts. */
    synchronized long cancelAll() {
        cancelAllAndCollectPending();
        return contextEpoch;
    }

    synchronized int queuedCount() {
        return pending.size();
    }

    synchronized boolean isPlaying() {
        return current != null;
    }
}

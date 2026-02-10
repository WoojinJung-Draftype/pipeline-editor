/**
 * Shared terminal output buffer store.
 * - Persists output per project to localStorage (survives refresh)
 * - Supports real-time subscriptions so multiple terminals can show the same output
 * - Used by RunPanel and ProjectManager to share execution output
 */

const STORAGE_KEY_PREFIX = 'term-buf-';
const MAX_BUFFER_SIZE = 150_000; // ~150KB per project

type OutputListener = (data: string, sourceId?: string) => void;

// Module-level listeners (outside Zustand to avoid serialization issues)
const listeners = new Map<string, Set<OutputListener>>();

/**
 * Append terminal output for a project.
 * Persists to localStorage and notifies all subscribers.
 * @param sourceId - identifies who wrote (e.g. 'runpanel', 'projmgr') so subscribers can skip their own writes
 */
export function appendOutput(projectId: string, data: string, sourceId?: string) {
  if (!projectId) return;
  const key = STORAGE_KEY_PREFIX + projectId;
  let buffer = localStorage.getItem(key) || '';
  buffer += data;
  if (buffer.length > MAX_BUFFER_SIZE) {
    buffer = buffer.slice(-MAX_BUFFER_SIZE);
  }
  localStorage.setItem(key, buffer);

  // Notify listeners
  const set = listeners.get(projectId);
  if (set) {
    set.forEach(fn => {
      try { fn(data, sourceId); } catch { /* ignore */ }
    });
  }
}

/** Get the full buffered output for a project (from localStorage). */
export function getBuffer(projectId: string): string {
  if (!projectId) return '';
  return localStorage.getItem(STORAGE_KEY_PREFIX + projectId) || '';
}

/** Clear the buffer for a project. */
export function clearBuffer(projectId: string) {
  if (!projectId) return;
  localStorage.removeItem(STORAGE_KEY_PREFIX + projectId);
}

/**
 * Subscribe to real-time output for a project.
 * Returns an unsubscribe function.
 * The listener receives (data, sourceId) — check sourceId to skip your own writes.
 */
export function subscribeOutput(projectId: string, listener: OutputListener): () => void {
  if (!listeners.has(projectId)) {
    listeners.set(projectId, new Set());
  }
  listeners.get(projectId)!.add(listener);

  return () => {
    const set = listeners.get(projectId);
    if (set) {
      set.delete(listener);
      if (set.size === 0) listeners.delete(projectId);
    }
  };
}

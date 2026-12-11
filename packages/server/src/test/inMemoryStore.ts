import type { LogEntry, MeetingState } from '@tcq/shared';
import type { MeetingStore } from '../store.js';

/**
 * In-memory implementation of MeetingStore for unit tests. Like a real
 * store, it hands out copies: `save` keeps one, so that changes to the live
 * state don't reach the saved one, and `load` and `loadAll` return them, so
 * that what's saved changes only when something is saved again.
 */
export class InMemoryStore implements MeetingStore {
  private data = new Map<string, MeetingState>();
  private logs = new Map<string, LogEntry[]>();

  async save(meeting: MeetingState): Promise<void> {
    this.data.set(meeting.id, structuredClone(meeting));
  }
  async load(meetingId: string): Promise<MeetingState | null> {
    const meeting = this.data.get(meetingId);
    return meeting ? structuredClone(meeting) : null;
  }
  async loadAll(): Promise<MeetingState[]> {
    return [...this.data.values()].map((meeting) => structuredClone(meeting));
  }
  async remove(meetingId: string): Promise<void> {
    this.data.delete(meetingId);
    this.logs.delete(meetingId);
  }
  async appendLog(meetingId: string, entry: LogEntry): Promise<void> {
    const existing = this.logs.get(meetingId) ?? [];
    existing.push(entry);
    this.logs.set(meetingId, existing);
  }
  async loadLog(meetingId: string): Promise<LogEntry[]> {
    return [...(this.logs.get(meetingId) ?? [])];
  }
}

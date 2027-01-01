import { isValidLiveRoomCode } from '@shared/editor/live/protocol';
import { LiveRoom, type InitRoomInput } from './room';

export class RoomManager {
  private readonly rooms = new Map<string, LiveRoom>();
  private readonly onRoomClosed: (code: string) => void;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(onRoomClosed: (code: string) => void) {
    this.onRoomClosed = onRoomClosed;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get totalConnections(): number {
    let total = 0;
    for (const room of this.rooms.values()) total += room.connectionCount;
    return total;
  }

  startSweep(intervalMs: number): void {
    this.stopSweep();
    this.sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const room of [...this.rooms.values()]) {
        room.sweep(now);
      }
    }, intervalMs);
    this.sweepTimer.unref();
  }

  stopSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  initRoom(input: InitRoomInput) {
    const code = input.code.toLowerCase();
    if (!isValidLiveRoomCode(code)) {
      throw new Error('Invalid room code');
    }
    const existing = this.rooms.get(code);
    if (existing) {
      existing.close('replaced');
    }
    const room = new LiveRoom({ ...input, code }, (closedCode) => {
      const current = this.rooms.get(closedCode);
      if (current === room) this.rooms.delete(closedCode);
      this.onRoomClosed(closedCode);
    });
    this.rooms.set(code, room);
    return room.issueHostInitTicket(input.sessionHash);
  }

  getRoom(rawCode: string): LiveRoom | null {
    const code = rawCode.toLowerCase();
    if (!isValidLiveRoomCode(code)) return null;
    const room = this.rooms.get(code);
    if (!room || room.isClosed || room.checkExpiry()) return null;
    return room;
  }

  closeAll(reason = 'server-shutdown'): void {
    for (const room of [...this.rooms.values()]) {
      room.close(reason);
    }
    this.rooms.clear();
  }
}

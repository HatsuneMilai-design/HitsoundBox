import { midiMessage } from './input';
export interface MidiState { status: string; devices: { id: string; name: string }[]; selected: string; connected: boolean }
export class WorkshopMidi {
  private access: MIDIAccess | null = null;
  private input: MIDIInput | null = null;
  private selected = '';
  private generation = 0;
  private disposed = false;
  private notify: (state: MidiState) => void;
  private on: (id: string, note: number, velocity: number) => void;
  private off: (id: string) => void;
  private stop: () => void;
  constructor(notify: (state: MidiState) => void, on: (id: string, note: number, velocity: number) => void, off: (id: string) => void, stop: () => void) { this.notify = notify; this.on = on; this.off = off; this.stop = stop; }
  async connect(request = () => navigator.requestMIDIAccess({ sysex: false })): Promise<void> {
    const generation = ++this.generation;
    this.emit('等待 MIDI 授权…');
    try {
      if (typeof navigator.requestMIDIAccess !== 'function' && arguments.length === 0) throw new Error('当前浏览器不支持 Web MIDI，请使用桌面 Chrome／Edge');
      const access = await request();
      if (this.disposed || generation !== this.generation) return;
      this.access = access;
      access.onstatechange = () => this.refresh();
      this.refresh();
    } catch (error) {
      if (!this.disposed && generation === this.generation) this.emit(error instanceof Error && error.message.includes('Web MIDI') ? error.message : 'MIDI 授权未成功；仍可使用屏幕或电脑琴键，点击可重试');
    }
  }
  private refresh(): void {
    const inputs = this.devices();
    this.select(inputs.some(input => input.id === this.selected) ? this.selected : (inputs[0]?.id ?? ''));
  }
  private devices(): MIDIInput[] { return this.access ? [...this.access.inputs.values()].filter(input => input.state === 'connected') : []; }
  select(id: string): void {
    this.stop();
    if (this.input) { this.input.onmidimessage = null; void this.input.close().catch(() => {}); }
    this.selected = id;
    this.input = this.devices().find(input => input.id === id) ?? null;
    if (this.input) {
      const input = this.input;
      input.onmidimessage = event => {
        if (!event.data || this.disposed || input !== this.input || document.hidden) return;
        const message = midiMessage(event.data);
        if (!message) return;
        const key = `midi:${id}:${message.channel}:${'note' in message ? message.note : ''}`;
        if (message.kind === 'on') this.on(key, message.note, message.velocity);
        else if (message.kind === 'off') this.off(key);
        else this.stop();
      };
      void input.open().catch(() => { if (this.input === input && !this.disposed) this.emit('无法打开此 MIDI 设备，请重新连接'); });
    }
    this.emit(this.input ? 'MIDI 已连接；支持音符与力度' : '未找到 MIDI 输入设备；连接设备后会自动识别');
  }
  private emit(status: string): void { this.notify({ status, devices: this.devices().map(input => ({ id: input.id, name: input.name || 'MIDI 键盘' })), selected: this.selected, connected: !!this.input }); }
  dispose(): void {
    this.disposed = true; this.generation++; this.stop();
    if (this.access) this.access.onstatechange = null;
    if (this.input) { this.input.onmidimessage = null; void this.input.close().catch(() => {}); }
    this.input = null; this.access = null;
  }
}

/** Master volume is available before any editor or audio graph is constructed. */
interface VolumeBus { input: { gain: { value: number } } }
const buses = new Set<WeakRef<VolumeBus>>();
let volume = 1;

export function registerMasterVolumeBus(bus: VolumeBus): void {
  bus.input.gain.value = volume;
  buses.add(new WeakRef(bus));
}

export function setMasterBusVolume(next: number): void {
  volume = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 0;
  for (const ref of buses) {
    const bus = ref.deref();
    if (bus) bus.input.gain.value = volume;
    else buses.delete(ref);
  }
}

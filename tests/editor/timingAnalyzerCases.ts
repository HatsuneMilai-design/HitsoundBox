import type { TimingWorkerInMessage as Input, TimingWorkerOutMessage as Output } from '@/editor/timing/timingAnalyzerTypes';

const auto = { mode: 'auto' } as const;
const locked = { mode: 'known-bpm', knownBpm: 120 } as const;
const verify = { mode: 'verify', knownBpm: 120, knownOffsetAudioMs: 100 } as const;

function clicks(rate: number, seconds: number, times: number[]) {
  const pcm = new Float32Array(rate * seconds);
  for (const ms of times) pcm[Math.round(ms * rate / 1000)] = 1;
  return pcm;
}

function grid(n: number, start = 100, bpm = 120) {
  return Array.from({ length: n }, (_, i) => start + i * 60000 / bpm);
}

function arrangement(rate: number, bpm: number, startMs: number) {
  const period = 60 / bpm;
  const pcm = new Float32Array(Math.ceil(rate * (startMs / 1000 + 96 * period)));
  let seed = 17;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    const angle = 2 * Math.PI * t;
    const chord = Math.sin(196 * angle) + Math.sin(246.94 * angle) + Math.sin(293.66 * angle);
    const bass = Math.sin(49 * angle + 0.5 * Math.sin(angle));
    pcm[i] = 0.12 * chord + 0.19 * bass;
    const elapsed = t - startMs / 1000;
    if (elapsed < 0) continue;
    const beat = elapsed % period;
    const subdivision = elapsed % (period / 4);
    const noise = 2 * (seed = seed * 16807 % 2147483647) / 2147483647 - 1;
    const kick = Math.sin(2 * Math.PI * (55 * beat + 1.6 * (1 - Math.exp(-40 * beat))));
    pcm[i] += 0.68 * kick * Math.exp(-28 * beat) + 0.32 * noise * Math.exp(-130 * subdivision);
  }
  return pcm;
}

function buffer(seconds: number) {
  const pcm = clicks(22050, seconds, grid(seconds * 2, 10));
  return { duration: seconds, numberOfChannels: 1, sampleRate: 22050, getChannelData: () => pcm };
}

class FakeWorker {
  onmessage: ((e: MessageEvent<Output>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  sent: Input[] = [];
  terminated = false;
  transfers: Transferable[][] = [];
  postMessage(data: Input, transfer: Transferable[] = []) {
    this.transfers.push(transfer);
    this.sent.push(structuredClone(data, { transfer }));
  }
  emit(data: Output) { this.onmessage?.({ data } as MessageEvent<Output>); }
  terminate() { this.terminated = true; }
}

export function timingAnalyzerCases(
  { it, expect, vi }: Pick<typeof import('vitest'), 'it' | 'expect' | 'vi'>,
  dsp: typeof import('@/editor/timing/timingAnalyzer'),
  Client: typeof import('@/editor/timing/timingAnalyzerClient').TimingAnalyzerClient,
  loadWorker: () => Promise<unknown>,
) {
  const { analyzeTimingBuffer: analyze, createTimingFeatureExtractor: extract, analyzeTimingFromFeatures: run } = dsp;
  const check = (times: number[], seconds = 48) => analyze([clicks(22050, seconds, times)], 22050, seconds * 1000, verify);

  it.each([[143, 137], [233, 12137]])('finds the %i BPM grid under chords, bass and sixteenth-note hats after %i ms', (bpm, start) => {
    const rate = 22050;
    const pcm = arrangement(rate, bpm, start);
    const f = extract(rate, 1, pcm.length * 1000 / rate);
    f.pushChunk([pcm], 0);
    const features = f.finalize();
    const period = 60000 / bpm;
    const r = run(features, auto);
    expect(r.status).toBe('ok');
    expect(r.bpm).toBeCloseTo(bpm, 1);
    for (const multiple of [0.5, 1, 2]) {
      expect(r.candidates?.some(c => Math.abs(c.bpm - bpm * multiple) < 0.1)).toBe(true);
    }
    for (const result of [r, run(features, { mode: 'known-bpm', knownBpm: bpm })]) {
      const delta = result.suggestedOffsetMs! - start;
      expect(Math.abs(delta - Math.round(delta / period) * period)).toBeLessThan(12);
      expect(result.firstReliableBeatMs!).toBeGreaterThan(start - 12);
    }
    const v = run(features, { mode: 'verify', knownBpm: bpm, knownOffsetAudioMs: start });
    expect(v.suggestedOffsetMs).toBe(start);
    expect(Math.abs(v.estimatedEndDriftMs!)).toBeLessThan(15);
  });

  it('rejects dense random attacks and a sub-second clip with several regular attacks', () => {
    let seed = 31;
    const attacks: number[] = [];
    for (let t = 0; t < 60000; t += 28 + 165 * (seed = seed * 16807 % 2147483647) / 2147483647) attacks.push(t);
    for (const [seconds, times] of [[60, attacks], [0.999, grid(5, 10, 250)]] as const) {
      for (const mode of [auto, locked, verify]) {
        const r = analyze([clicks(22050, seconds, times)], 22050, seconds * 1000, mode);
        expect(r.status).toBe('insufficient');
        expect(r.bpm).toBeNull();
      }
    }
  });

  it.each([55, 273])('fits a periodic train at %i BPM near a search boundary', bpm => {
    const rate = 22050;
    const pcm = clicks(rate, 32, grid(Math.floor(30 * bpm / 60), 71, bpm));
    const r = analyze([pcm], rate, 32000, auto);
    expect(r.status).toBe('ok');
    expect(r.bpm).toBeCloseTo(bpm, 2);
    expect(r.suggestedOffsetMs).toBeCloseTo(71, 1);
  });

  it.each([22050, 44100, 48000, 96000])('fits 5 minutes at %i Hz and retains both octaves', (rate) => {
    const pcm = clicks(rate, 300, grid(620, 137.25, 123.456));
    const f = extract(rate, 1, 300000);
    for (let i = 0; i < pcm.length; i += rate * 4) f.pushChunk([pcm.subarray(i, i + rate * 4)], i);
    const features = f.finalize();
    expect(features.totalSamples).toBe(pcm.length);
    const bytes = Object.values(features).reduce<number>((n, x) => n + (ArrayBuffer.isView(x) ? x.byteLength : 0), 0);
    const r = run(features, auto);
    const start = performance.now();
    const again = run(features, { ...locked, knownBpm: 123.456 });
    console.log({ rate, bpm: r.bpm, offset: r.suggestedOffsetMs, bytesPerMinute: bytes / 5, recomputeMs: performance.now() - start });
    expect(bytes).toBeLessThan(5000000);
    expect(r.status).toBe('ok');
    expect(Math.abs(r.bpm! - 123.456)).toBeLessThanOrEqual(0.0005);
    expect(Math.abs(r.suggestedOffsetMs! - 137.25)).toBeLessThanOrEqual(0.5);
    expect(again.suggestedOffsetMs).toBeCloseTo(137.25, 1);
    for (const bpm of [61.728, 246.912]) expect(r.candidates?.some(c => Math.abs(c.bpm - bpm) < 0.01)).toBe(true);
  });

  it('streams across arbitrary cuts, including an interpolated peak exactly at a chunk boundary', () => {
    const pcm = clicks(48000, 20, grid(40, 0));
    for (let i = 24000; i < pcm.length; i += 24000) {
      pcm[i - 1] = 0.25;
      pcm[i + 1] = 0.75;
    }
    const right = pcm.map(x => -x);
    const f = extract(48000, 2, 20000);
    for (let i = 0; i < pcm.length; i += 192000) f.pushChunk([pcm, right].map(p => p.subarray(i, i + 192000)), i);
    const r = run(f.finalize(), auto);
    expect(r).toEqual(analyze([pcm, right], 48000, 20000, auto));
    expect(r.bpm).toBeCloseTo(120, 3);
    expect(r.firstReliableBeatMs).toBeCloseTo(0, 2);
    expect(r.suggestedOffsetMs).toBeGreaterThan(0);
    expect(r.suggestedOffsetMs!).toBeLessThan(0.01);
  });

  it('rejects discontinuous or mismatched chunks and writes after finalize', () => {
    const f = extract(44100, 2, 20);
    const a = new Float32Array(882);
    expect(() => f.pushChunk([a, a], 1)).toThrow();
    expect(() => f.pushChunk([a, a.subarray(1)], 0)).toThrow();
    f.pushChunk([a, a], 0);
    f.finalize();
    expect(() => f.pushChunk([a, a], 882)).toThrow();
  });

  it('uses the first supported onset after silence, skipping isolated clicks and missing beats', () => {
    const times = [100, ...grid(50, 30100).filter((_, i) => i % 6 !== 2), 33200, 33300];
    const pcm = clicks(44100, 56, times);
    for (const mode of [locked, auto]) {
      const r = analyze([pcm], 44100, 56000, mode);
      expect(r.bpm).toBeCloseTo(120, 3);
      expect(r.phaseMs).toBeCloseTo(100, 1);
      expect(r.firstReliableBeatMs).toBeCloseTo(30100, 1);
      expect(r.suggestedOffsetMs).toBeCloseTo(30100, 1);
      expect(r.asciiTimeline.startsWith('??')).toBe(true);
    }
  });

  it('reports approximate periodicity with too few beats for a precise fit', () => {
    const r = analyze([clicks(44100, 3, grid(5))], 44100, 3000, auto);
    expect(r.status).toBe('approximate');
    expect(r.approximateBpm).toBeCloseTo(120, 1);
    expect(dsp.convertAudioResultToMapTime(r, 121).phaseMs).toBeCloseTo(479, 1);
  });

  it('rejects silence, single hits, tiny clips, aperiodic audio and invalid locks with finite output', () => {
    for (const pcm of [new Float32Array(0), new Float32Array(10), clicks(22050, 10, []),
      clicks(22050, 10, [300]), clicks(22050, 10, [100, 355, 938, 2204, 2930, 3151, 4930, 6576, 9071])]) {
      for (const mode of [auto, { ...verify, knownBpm: 0 }, { ...locked, knownBpm: Infinity }, { ...verify, knownOffsetAudioMs: NaN }]) {
        const r = analyze([pcm], 22050, pcm.length / 22.05, mode);
        expect(r.status).toBe('insufficient');
        expect(r.bpm).toBeNull();
        JSON.stringify(r, (_, v) => {
          if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
          return v;
        });
      }
    }
  });

  it.each([[0, ' '], [12, '+'], [-12, '-']] as const)('locks verify even for a constant %i ms error', (delta, symbol) => {
    const r = check(grid(96, 100 + delta));
    expect(r.bpm).toBe(120);
    expect(r.phaseMs).toBe(100);
    expect(r.suggestedOffsetMs).toBe(100);
    expect(r.asciiTimeline.length).toBeGreaterThan(4);
    expect(r.asciiTimeline).toBe(symbol.repeat(r.segments.length));
    expect(r.segments[0].medianErrorMs).toBeCloseTo(delta, 1);
    expect(r.segments.at(-1)?.endMs).toBe(48000);
  });

  it.each([-4, 4])('unwraps %i ms/beat drift through half a beat without moving the grid', slope => {
    const r = check(grid(96).map((t, i) => t + slope * i), 49);
    expect(r.phaseMs).toBe(100);
    expect(r.asciiTimeline).toContain('#');
    expect(r.segments.filter(s => s.beatCount >= 6).at(-1)!.medianErrorMs * Math.sign(slope)).toBeGreaterThan(300);
    expect(Math.abs(r.estimatedEndDriftMs! - 96 * slope)).toBeLessThan(15);
    expect(r.segments[0].slopeMsPerBeat).toBeCloseTo(slope, 2);
  });

  it('finds sustained tempo and phase changes but not a brief fill, break or random jitter', () => {
    const times = grid(96);
    for (const change of [(i: number) => i * 6, () => 42]) {
      const r = check(times.map((t, i) => i < 48 ? t : t + change(i - 48)));
      expect(r.asciiTimeline).toContain('#');
      expect(r.segments[0].kind).toBe('ok');
    }
    const fill = check([...times.filter((_, i) => i < 32 || i > 62), ...grid(8, 2100, 360)]);
    expect(fill.asciiTimeline).toContain('?');
    expect(fill.asciiTimeline).not.toContain('#');
    let seed = 83;
    const jitter = check(times.map(t => t + 24 * ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5)));
    expect(jitter.asciiTimeline).toContain('.');
    expect(jitter.asciiTimeline).not.toContain('#');
    expect(jitter.asciiTimeline).toBe(jitter.segments.map(s => s.symbol).join(''));
    expect(check(times.map((t, i) => t + (i >= 40 && i <= 45 ? 55 : 0))).asciiTimeline).not.toContain('#');
  });

  it('converts map times once and reuses fallback features after the old signal is aborted', async () => {
    const client = new Client();
    const controller = new AbortController();
    const b = buffer(20);
    const progress: number[] = [];
    const r = await client.analyze(b, 0, { ...locked, signal: controller.signal, onProgress: p => progress.push(p) });
    expect(r.suggestedOffsetMs).toBeCloseTo(-11, 1);
    expect(r.firstReliableBeatMs).toBeCloseTo(-11, 1);
    expect(r.phaseMs).toBeCloseTo(489, 1);
    expect(r.segments[0].startMs).toBe(-21);
    expect(progress.at(-1)).toBe(1);
    expect(progress.length).toBeGreaterThanOrEqual(5);
    controller.abort();
    b.getChannelData().fill(0);
    const v = await client.recompute(0, { mode: 'verify', knownBpm: 120, knownOffsetMs: -11 });
    expect(v.suggestedOffsetMs).toBe(-11);
    expect(v.asciiTimeline.trim()).toBe('');
    expect((await client.recompute(0, { ...locked, audioOffsetMs: 0 })).suggestedOffsetMs).toBeCloseTo(10, 1);
    await expect(client.recompute('0', auto)).rejects.toThrow();
    client.dispose();
  });

  it('aborts fallback during progress and never caches a partial result', async () => {
    const client = new Client();
    const ac = new AbortController();
    await expect(client.analyze(buffer(12), 1, { ...auto, signal: ac.signal, onProgress: () => ac.abort() }))
      .rejects.toMatchObject({ name: 'AbortError' });
    await expect(client.recompute(1, auto)).rejects.toThrow();
  });

  it('yields in fallback mode when chunk work exceeds the slice budget and allows abort between slices', async () => {
    const client = new Client();
    const ac = new AbortController();
    let now = 0;
    let lastProgress = 0;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => (now += 20));
    try {
      const pending = client.analyze(buffer(12), 2, {
        ...auto,
        signal: ac.signal,
        onProgress: (p) => {
          lastProgress = p;
          if (p > 0.2 && !ac.signal.aborted) setTimeout(() => ac.abort(), 0);
        },
      });
      expect(ac.signal.aborted).toBe(false);
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(lastProgress).toBeLessThan(0.85);
    } finally {
      perfSpy.mockRestore();
      client.dispose();
    }
  });

  it('transfers only two 4s copies, ignores foreign or duplicate ACKs, and reuses the worker', async () => {
    const w = new FakeWorker();
    const client = new Client({ workerFactory: () => w });
    const b = buffer(17);
    const source = b.getChannelData();
    const pending = client.analyze(b, 'a', { mode: 'verify', knownOffsetMs: -11, knownBpm: 120 });
    const chunks = () => w.sent.filter(m => m.type === 'chunk');
    expect(chunks()).toHaveLength(2);
    expect(w.transfers[1][0]).toBeInstanceOf(ArrayBuffer);
    expect((w.transfers[1][0] as ArrayBuffer).byteLength).toBe(0);
    const requestId = w.sent[0].requestId;
    const ack = (chunkIndex: number, id = requestId) =>
      w.emit({ type: 'ack', requestId: id, chunkIndex, progress: 0.2 });
    ack(0, requestId - 1);
    ack(4);
    expect(chunks()).toHaveLength(2);
    ack(1);
    ack(1);
    expect(chunks()).toHaveLength(3);
    ack(0);
    ack(2);
    ack(3);
    expect(w.sent.at(-1)?.type).toBe('chunk');
    ack(4);
    expect(chunks().map(m => m.startSample)).toEqual([0, 4, 8, 12, 16].map(n => n * 22050));
    expect(chunks().map(m => m.channels[0].length / 22050)).toEqual([4, 4, 4, 4, 1]);
    expect(source.length).toBe(17 * 22050);
    expect(w.sent.at(-1)).toMatchObject({ type: 'finalize', knownOffsetAudioMs: 10 });
    const result = analyze([source], 22050, 17000, locked);
    w.emit({ type: 'result', requestId, result });
    expect((await pending).suggestedOffsetMs).toBeCloseTo(-11, 1);
    const again = client.recompute('a', { ...locked, audioOffsetMs: 4 });
    const last = w.sent.at(-1)!;
    expect(last.type).toBe('recompute');
    expect(last.requestId).not.toBe(requestId);
    w.emit({ type: 'error', requestId, message: 'old' });
    w.emit({ type: 'result', requestId: last.requestId, result });
    expect((await again).suggestedOffsetMs).toBeCloseTo(6, 1);
    expect(chunks()).toHaveLength(5);
    client.dispose();
    expect(w.terminated).toBe(true);
  });

  it('terminates superseded generations, rejects aborts, and ignores late events even with reused IDs', async () => {
    const workers: FakeWorker[] = [];
    const client = new Client({ workerFactory: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    } });
    const b = buffer(10);
    const ac = new AbortController();
    const first = client.analyze(b, 'old', auto);
    const late = workers[0].onmessage!;
    const next = client.analyze(b, 'new', { ...auto, signal: ac.signal });
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0].terminated).toBe(true);
    late({ data: { type: 'error', requestId: workers[1].sent[0].requestId, message: 'stale' } } as MessageEvent<Output>);
    ac.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
    await expect(client.analyze(b, 1, { ...auto, signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers).toHaveLength(2);
    const failed = client.analyze(b, 1, auto);
    workers[2].onerror!({ message: 'worker crashed' } as ErrorEvent);
    await expect(failed).rejects.toThrow('worker crashed');
    const cancelled = client.analyze(b, 1, auto);
    client.cancel();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const last = client.analyze(b, 2, auto);
    client.dispose();
    await expect(last).rejects.toMatchObject({ name: 'AbortError' });
    await expect(client.analyze(b, 1, auto)).rejects.toThrow();
    expect(workers.every(w => w.terminated)).toBe(true);
  });

  it('runs the actual worker protocol, validates coverage and invalidates cache on cancel', async () => {
    let listener!: (event: { data: Input }) => void;
    const replies: Output[] = [];
    vi.stubGlobal('self', {
      addEventListener: (_: string, handler: typeof listener) => { listener = handler; },
      postMessage: (m: Output) => replies.push(m),
    });
    try {
      await loadWorker();
      const send = (data: Input) => listener({ data });
      const pcm = buffer(12).getChannelData();
      const init = { type: 'init', requestId: 1, durationMs: 12000, totalSamples: pcm.length, numberOfChannels: 1, sampleRate: 22050 } as const;
      send(init);
      send({ type: 'finalize', requestId: 1, ...auto });
      expect(replies.at(-1)?.type).toBe('error');
      send({ ...init, requestId: 2 });
      for (let i = 0; i < 3; i++) {
        send({ type: 'chunk', requestId: 2, chunkIndex: i, startSample: i * 88200,
          channels: [pcm.slice(i * 88200, (i + 1) * 88200)] });
      }
      const acks = replies.filter(m => m.type === 'ack');
      expect(acks).toHaveLength(3);
      expect(acks[0].progress).toBeLessThan(acks[2].progress);
      send({ type: 'finalize', requestId: 2, ...locked });
      const raw = replies.at(-1);
      expect(raw?.type === 'result' && raw.result.suggestedOffsetMs).toBeCloseTo(10, 1);
      send({ type: 'recompute', requestId: 3, ...verify, knownOffsetAudioMs: 10 });
      expect(replies.at(-1)).toMatchObject({ type: 'result', requestId: 3, result: { suggestedOffsetMs: 10 } });
      send({ type: 'cancel', requestId: 3 });
      send({ type: 'recompute', requestId: 4, ...locked });
      expect(replies.at(-1)).toMatchObject({ type: 'error', requestId: 4 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
}

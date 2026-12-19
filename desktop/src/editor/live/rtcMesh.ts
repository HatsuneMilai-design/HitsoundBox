// 主机星型 WebRTC DataChannel 传输层（零 Cloudflare DO 额度承载高频光标、画笔与拖拽预览；
// 双方均支持时按需协商独立二进制通道 hsb-live-assets 直传音频/背景/自定义音效，与光标通道隔离零队头阻塞）。
// NAT/防火墙穿透失败或尚未建连的节点自动走 DO WebSocket 低频回退通道，调用方无感切换。

import { P2P_ASSET_CHUNK_BYTES } from './liveAssetTransfer';
import type { LiveEphemeralMessage, LiveIceServer, LiveRtcSignal } from './protocol';

export const DEFAULT_ICE_SERVERS: readonly RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

const MAX_BUFFERED_BYTES = 32_768;
const ASSET_CHANNEL_LABEL = 'hsb-live-assets';
const ASSET_CHANNEL_ID = 10;
const ASSET_LOW_WATER_BYTES = 64 * 1024;
const ASSET_HIGH_WATER_BYTES = 256 * 1024;

interface PeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  assetDc: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  remoteSet: boolean;
}

export interface LiveRtcMeshOptions {
  isHost: boolean;
  selfClientId: string;
  iceServers?: readonly LiveIceServer[];
  sendSignal: (to: string, signal: LiveRtcSignal) => void;
  onMessage: (fromPeerId: string, payload: LiveEphemeralMessage) => void;
  onPeerStateChange: (openPeerIds: ReadonlySet<string>) => void;
  onAssetControl?: (fromPeerId: string, payload: Record<string, unknown>) => void;
  onAssetBinary?: (fromPeerId: string, data: ArrayBuffer) => void;
  onAssetPeerStateChange?: (openAssetPeerIds: ReadonlySet<string>) => void;
}

export class LiveRtcMesh {
  private readonly opts: LiveRtcMeshOptions;
  private readonly iceServers: RTCIceServer[];
  private readonly peers = new Map<string, PeerSlot>();
  private readonly openPeers = new Set<string>();
  private readonly openAssetPeers = new Set<string>();
  private disposed = false;

  constructor(opts: LiveRtcMeshOptions) {
    this.opts = opts;
    this.iceServers =
      opts.iceServers && opts.iceServers.length > 0
        ? opts.iceServers.map((s) => ({ ...s }))
        : DEFAULT_ICE_SERVERS.map((s) => ({ ...s }));
  }

  static isSupported(): boolean {
    return typeof RTCPeerConnection !== 'undefined';
  }

  get openCount(): number {
    return this.openPeers.size;
  }

  hasOpenPeer(): boolean {
    return this.openPeers.size > 0;
  }

  isPeerOpen(peerId: string): boolean {
    return this.openPeers.has(peerId);
  }

  isAssetPeerOpen(peerId: string): boolean {
    return this.openAssetPeers.has(peerId);
  }

  getOpenAssetPeerIds(): ReadonlySet<string> {
    return this.openAssetPeers;
  }

  /** 主播向新加入的观众发起 Offer 建连（仅主播调用）。 */
  connectToViewer(viewerId: string): void {
    if (this.disposed || !this.opts.isHost || !LiveRtcMesh.isSupported()) return;
    if (viewerId === this.opts.selfClientId || this.peers.has(viewerId)) return;

    const slot = this.createPeerSlot(viewerId);
    const dc = slot.pc.createDataChannel('hsb-live', { ordered: true });
    this.attachDataChannel(slot, dc);

    void (async () => {
      try {
        const offer = await slot.pc.createOffer();
        if (this.disposed || this.peers.get(viewerId) !== slot) return;
        await slot.pc.setLocalDescription(offer);
        if (offer.sdp) {
          this.opts.sendSignal(viewerId, { kind: 'offer', sdp: offer.sdp, assetChannel: true });
        }
      } catch {
        this.cleanupPeerSlot(viewerId, slot);
      }
    })();
  }

  /** 处理来自 DO WS 的信令消息（主播处理 answer/ice；观众处理 offer/ice）。 */
  handleSignal(fromPeerId: string, signal: LiveRtcSignal): void {
    if (this.disposed || !LiveRtcMesh.isSupported()) return;

    if (signal.kind === 'offer') {
      if (this.opts.isHost) return;
      this.disconnectPeer(fromPeerId);
      const slot = this.createPeerSlot(fromPeerId);
      slot.pc.ondatachannel = (event) => {
        if (!event.channel.label || event.channel.label === 'hsb-live') {
          this.attachDataChannel(slot, event.channel);
        }
      };
      const enableAsset = signal.assetChannel === true;
      if (enableAsset) {
        this.openNegotiatedAssetChannel(slot);
      }
      void (async () => {
        try {
          await slot.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
          slot.remoteSet = true;
          await this.flushPendingIce(slot);
          const answer = await slot.pc.createAnswer();
          if (this.disposed || this.peers.get(fromPeerId) !== slot) return;
          await slot.pc.setLocalDescription(answer);
          if (answer.sdp) {
            this.opts.sendSignal(fromPeerId, {
              kind: 'answer',
              sdp: answer.sdp,
              ...(enableAsset ? { assetChannel: true } : {}),
            });
          }
        } catch {
          this.cleanupPeerSlot(fromPeerId, slot);
        }
      })();
      return;
    }

    const slot = this.peers.get(fromPeerId);
    if (!slot) return;

    if (signal.kind === 'answer') {
      if (!this.opts.isHost) return;
      if (signal.assetChannel === true && !slot.assetDc) {
        this.openNegotiatedAssetChannel(slot);
      }
      void (async () => {
        try {
          await slot.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
          slot.remoteSet = true;
          await this.flushPendingIce(slot);
        } catch {
          this.cleanupPeerSlot(fromPeerId, slot);
        }
      })();
      return;
    }

    if (signal.kind === 'ice') {
      const candidate: RTCIceCandidateInit = {
        candidate: signal.candidate,
        sdpMid: signal.sdpMid ?? undefined,
        sdpMLineIndex: signal.sdpMLineIndex ?? undefined,
      };
      if (!slot.remoteSet) {
        if (slot.pendingIce.length < 64) slot.pendingIce.push(candidate);
        return;
      }
      void slot.pc.addIceCandidate(candidate).catch(() => {});
    }
  }

  /** 向指定节点或全部已连通节点发送临时消息；返回是否所有目标已通过 P2P 发出。 */
  broadcast(payload: LiveEphemeralMessage, excludePeerId?: string): { sentPeerIds: Set<string> } {
    const sentPeerIds = new Set<string>();
    if (this.disposed || this.openPeers.size === 0) return { sentPeerIds };
    const text = JSON.stringify(payload);
    for (const peerId of this.openPeers) {
      if (excludePeerId && peerId === excludePeerId) continue;
      const slot = this.peers.get(peerId);
      const dc = slot?.dc;
      if (!dc || dc.readyState !== 'open') continue;
      // 光标移动消息可丢弃防积压；画笔与预览尽量保送。
      if (payload.kind === 'presence' && dc.bufferedAmount > MAX_BUFFERED_BYTES) continue;
      try {
        dc.send(text);
        sentPeerIds.add(peerId);
      } catch {
        // ignore transient send error
      }
    }
    return { sentPeerIds };
  }

  sendTo(peerId: string, payload: LiveEphemeralMessage): boolean {
    if (this.disposed) return false;
    const dc = this.peers.get(peerId)?.dc;
    if (!dc || dc.readyState !== 'open') return false;
    if (payload.kind === 'presence' && dc.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    try {
      dc.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /** 向已建连的 P2P 资源通道发送控制 JSON（与高频光标通道隔离）。 */
  sendAssetControl(peerId: string, payload: Record<string, unknown>): boolean {
    if (this.disposed || !this.openAssetPeers.has(peerId)) return false;
    const dc = this.peers.get(peerId)?.assetDc;
    if (!dc || dc.readyState !== 'open') return false;
    try {
      dc.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /** 向已建连的 P2P 资源通道发送二进制分片。 */
  sendAssetBinary(peerId: string, data: ArrayBuffer | Uint8Array): boolean {
    if (this.disposed || !this.openAssetPeers.has(peerId)) return false;
    const dc = this.peers.get(peerId)?.assetDc;
    if (!dc || dc.readyState !== 'open') return false;
    try {
      if (data instanceof ArrayBuffer) {
        dc.send(data);
      } else {
        const view =
          data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
            ? (data as Uint8Array<ArrayBuffer>)
            : data.slice();
        dc.send(view);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 等待 P2P 资源通道发送缓冲区排空至安全水位，避免大文件撑爆 SCTP 缓冲。 */
  waitForAssetDrain(peerId: string, signal?: AbortSignal): Promise<boolean> {
    if (this.disposed || signal?.aborted || !this.openAssetPeers.has(peerId)) {
      return Promise.resolve(false);
    }
    const dc = this.peers.get(peerId)?.assetDc;
    if (!dc || dc.readyState !== 'open') return Promise.resolve(false);
    if (dc.bufferedAmount <= ASSET_HIGH_WATER_BYTES) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        globalThis.clearInterval(poll);
        dc.removeEventListener?.('bufferedamountlow', onLow);
        dc.removeEventListener?.('close', onClose);
        dc.removeEventListener?.('error', onClose);
        signal?.removeEventListener('abort', onAbort);
        resolve(ok);
      };
      const onLow = () => {
        if (dc.readyState !== 'open' || this.disposed) done(false);
        else if (dc.bufferedAmount <= ASSET_HIGH_WATER_BYTES) done(true);
      };
      const onClose = () => done(false);
      const onAbort = () => done(false);

      try {
        dc.bufferedAmountLowThreshold = ASSET_LOW_WATER_BYTES;
      } catch {
        // ignore unsupported threshold setter in mocks
      }
      dc.addEventListener?.('bufferedamountlow', onLow);
      dc.addEventListener?.('close', onClose);
      dc.addEventListener?.('error', onClose);
      signal?.addEventListener('abort', onAbort, { once: true });
      const poll = globalThis.setInterval(() => {
        if (this.disposed || signal?.aborted || dc.readyState !== 'open') {
          done(false);
        } else if (dc.bufferedAmount <= ASSET_HIGH_WATER_BYTES) {
          done(true);
        }
      }, 25);
    });
  }

  private cleanupPeerSlot(peerId: string, slot: PeerSlot): void {
    if (this.peers.get(peerId) === slot) {
      this.disconnectPeer(peerId);
      return;
    }
    if (slot.assetDc) {
      slot.assetDc.onopen = null;
      slot.assetDc.onclose = null;
      slot.assetDc.onerror = null;
      slot.assetDc.onmessage = null;
      try {
        slot.assetDc.close();
      } catch {
        // ignore
      }
    }
    if (slot.dc) {
      slot.dc.onopen = null;
      slot.dc.onclose = null;
      slot.dc.onerror = null;
      slot.dc.onmessage = null;
      try {
        slot.dc.close();
      } catch {
        // ignore
      }
    }
    try {
      slot.pc.close();
    } catch {
      // ignore
    }
  }

  disconnectPeer(peerId: string): void {
    const slot = this.peers.get(peerId);
    if (!slot) return;
    this.peers.delete(peerId);
    const wasOpen = this.openPeers.delete(peerId);
    const wasAssetOpen = this.openAssetPeers.delete(peerId);
    if (slot.assetDc) {
      slot.assetDc.onopen = null;
      slot.assetDc.onclose = null;
      slot.assetDc.onerror = null;
      slot.assetDc.onmessage = null;
      try {
        slot.assetDc.close();
      } catch {
        // ignore
      }
    }
    if (slot.dc) {
      slot.dc.onopen = null;
      slot.dc.onclose = null;
      slot.dc.onerror = null;
      slot.dc.onmessage = null;
      try {
        slot.dc.close();
      } catch {
        // ignore
      }
    }
    slot.pc.onicecandidate = null;
    slot.pc.onconnectionstatechange = null;
    slot.pc.ondatachannel = null;
    try {
      slot.pc.close();
    } catch {
      // ignore
    }
    if (wasOpen) this.opts.onPeerStateChange(new Set(this.openPeers));
    if (wasAssetOpen) this.opts.onAssetPeerStateChange?.(new Set(this.openAssetPeers));
  }

  dispose(): void {
    this.disposed = true;
    for (const peerId of [...this.peers.keys()]) {
      this.disconnectPeer(peerId);
    }
  }

  private createPeerSlot(peerId: string): PeerSlot {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const slot: PeerSlot = { peerId, pc, dc: null, assetDc: null, pendingIce: [], remoteSet: false };
    this.peers.set(peerId, slot);

    pc.onicecandidate = (event) => {
      if (this.disposed || this.peers.get(peerId) !== slot || !event.candidate) return;
      this.opts.sendSignal(peerId, {
        kind: 'ice',
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.disposed || this.peers.get(peerId) !== slot) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.disconnectPeer(peerId);
      }
    };
    return slot;
  }

  private openNegotiatedAssetChannel(slot: PeerSlot): void {
    try {
      const adc = slot.pc.createDataChannel(ASSET_CHANNEL_LABEL, {
        negotiated: true,
        id: ASSET_CHANNEL_ID,
        ordered: true,
      });
      this.attachAssetChannel(slot, adc);
    } catch {
      // ignore if PeerConnection does not support negotiated data channels
    }
  }

  private attachDataChannel(slot: PeerSlot, dc: RTCDataChannel): void {
    slot.dc = dc;
    dc.onopen = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      this.openPeers.add(slot.peerId);
      this.opts.onPeerStateChange(new Set(this.openPeers));
    };
    dc.onclose = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      if (this.openPeers.delete(slot.peerId)) {
        this.opts.onPeerStateChange(new Set(this.openPeers));
      }
    };
    dc.onerror = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      if (this.openPeers.delete(slot.peerId)) {
        this.opts.onPeerStateChange(new Set(this.openPeers));
      }
    };
    dc.onmessage = (event) => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot || typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as LiveEphemeralMessage;
        if (!parsed || typeof parsed !== 'object' || typeof parsed.kind !== 'string') return;
        this.opts.onMessage(slot.peerId, parsed);
      } catch {
        // ignore malformed packet
      }
    };
  }

  private attachAssetChannel(slot: PeerSlot, dc: RTCDataChannel): void {
    slot.assetDc = dc;
    try {
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = ASSET_LOW_WATER_BYTES;
    } catch {
      // ignore read-only properties in minimal mocks
    }
    dc.onopen = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      this.openAssetPeers.add(slot.peerId);
      this.opts.onAssetPeerStateChange?.(new Set(this.openAssetPeers));
    };
    dc.onclose = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      if (this.openAssetPeers.delete(slot.peerId)) {
        this.opts.onAssetPeerStateChange?.(new Set(this.openAssetPeers));
      }
    };
    dc.onerror = () => {
      if (this.disposed || this.peers.get(slot.peerId) !== slot) return;
      if (this.openAssetPeers.delete(slot.peerId)) {
        this.opts.onAssetPeerStateChange?.(new Set(this.openAssetPeers));
      }
    };
    const current = () => !this.disposed && this.peers.get(slot.peerId) === slot && slot.assetDc === dc;
    const deliver = (payload: unknown) => {
      if (typeof payload === 'string') {
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          if (!parsed || typeof parsed !== 'object') return;
          this.opts.onAssetControl?.(slot.peerId, parsed);
        } catch {
          // ignore malformed control message
        }
        return;
      }
      if (payload instanceof ArrayBuffer) {
        this.opts.onAssetBinary?.(slot.peerId, payload);
      } else if (ArrayBuffer.isView(payload)) {
        const copy = new Uint8Array(payload.byteLength);
        copy.set(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
        this.opts.onAssetBinary?.(slot.peerId, copy.buffer);
      }
    };

    // Some browsers still deliver Blobs. Preserve ordered delivery of the
    // following control frames (especially end) while converting one at a time.
    let pending = 0;
    let chain = Promise.resolve();
    dc.onmessage = ({ data }) => {
      if (!current()) return;
      const blob = typeof Blob !== 'undefined' && data instanceof Blob ? data : null;
      if (blob && blob.size > P2P_ASSET_CHUNK_BYTES + 4) return;
      if (!blob && pending === 0) { deliver(data); return; }
      if (pending >= 256) {
        dc.onmessage = null;
        dc.close();
        return;
      }
      pending++;
      chain = chain.then(async () => {
        if (!current()) return;
        const payload = blob ? await blob.arrayBuffer() : data;
        if (current()) deliver(payload);
      }).catch(() => {}).finally(() => { pending--; });
    };
  }

  private async flushPendingIce(slot: PeerSlot): Promise<void> {
    const list = slot.pendingIce.splice(0);
    for (const c of list) {
      try {
        await slot.pc.addIceCandidate(c);
      } catch {
        // ignore
      }
    }
  }
}

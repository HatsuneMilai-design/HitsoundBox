// LiveRtcMesh 仅通过 hsb-live 传输高频光标、画笔和拖拽预览等临时消息。
// 未建连或连接失败时由 LiveSession 自动回退到 DO WebSocket。
// 音频、背景、自定义音效和兄弟难度等资源统一通过云端 R2 或官网谱面镜像加载。

import type { LiveEphemeralMessage, LiveIceServer, LiveRtcSignal } from './protocol';

export const DEFAULT_ICE_SERVERS: readonly RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

const MAX_BUFFERED_BYTES = 32_768;

interface PeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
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
}

export class LiveRtcMesh {
  private readonly opts: LiveRtcMeshOptions;
  private readonly iceServers: RTCIceServer[];
  private readonly peers = new Map<string, PeerSlot>();
  private readonly openPeers = new Set<string>();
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
          this.opts.sendSignal(viewerId, { kind: 'offer', sdp: offer.sdp });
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
      void (async () => {
        try {
          await slot.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
          slot.remoteSet = true;
          await this.flushPendingIce(slot);
          const answer = await slot.pc.createAnswer();
          if (this.disposed || this.peers.get(fromPeerId) !== slot) return;
          await slot.pc.setLocalDescription(answer);
          if (answer.sdp) {
            this.opts.sendSignal(fromPeerId, { kind: 'answer', sdp: answer.sdp });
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
      const candidate: RTCIceCandidateInit = typeof signal.candidate === 'string' ? {
        candidate: signal.candidate,
        sdpMid: signal.sdpMid ?? undefined,
        sdpMLineIndex: signal.sdpMLineIndex ?? undefined,
      } : signal.candidate;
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

  private cleanupPeerSlot(peerId: string, slot: PeerSlot): void {
    if (this.peers.get(peerId) === slot) {
      this.disconnectPeer(peerId);
      return;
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
  }

  dispose(): void {
    this.disposed = true;
    for (const peerId of [...this.peers.keys()]) {
      this.disconnectPeer(peerId);
    }
  }

  private createPeerSlot(peerId: string): PeerSlot {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const slot: PeerSlot = { peerId, pc, dc: null, pendingIce: [], remoteSet: false };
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

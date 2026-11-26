// WebSocket client with automatic reconnect + session resume and bounded offline audio buffering.

export type ConnState = "disconnected" | "connecting" | "connected" | "reconnecting";

export interface StreamOptions {
  onEvent: (ev: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  onState: (s: ConnState) => void;
}

const MAX_BUFFERED_FRAMES = 1200; // 120 s of 100 ms frames kept while the socket is down

export class StreamClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending: ArrayBuffer[] = [];
  private sessionId: string | null = null;
  private closedByUser = false;
  private retry = 0;
  droppedWhileOffline = 0;
  private opts: StreamOptions;

  constructor(opts: StreamOptions) {
    this.opts = opts;
  }

  get id() {
    return this.sessionId;
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const q = this.sessionId ? `?session_id=${encodeURIComponent(this.sessionId)}` : "";
      const ws = new WebSocket(`${proto}://${location.host}/ws/stream${q}`);
      ws.binaryType = "arraybuffer";
      this.opts.onState(this.retry ? "reconnecting" : "connecting");
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.ws = ws;
        this.retry = 0;
        this.opts.onState("connected");
        // flush audio captured while offline, in order
        const buf = this.pending;
        this.pending = [];
        for (const b of buf) ws.send(b);
        resolve();
      };
      ws.onmessage = (e) => {
        const ev = JSON.parse(e.data as string);
        if (ev.type === "ready") this.sessionId = ev.session_id;
        if (ev.type === "stopped") this.sessionId = null;
        this.opts.onEvent(ev);
      };
      ws.onclose = () => {
        this.ws = null;
        if (!opened) reject(new Error("WebSocket connection failed"));
        if (this.closedByUser) {
          this.opts.onState("disconnected");
          return;
        }
        this.opts.onState("reconnecting");
        const delay = Math.min(5000, 500 * 2 ** this.retry++);
        setTimeout(() => this.connect().catch(() => undefined), delay);
      };
    });
  }

  sendJson(obj: object) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  sendAudio(pcm: ArrayBuffer) {
    const frame = new Uint8Array(4 + pcm.byteLength);
    new DataView(frame.buffer).setUint32(0, this.seq++, true);
    frame.set(new Uint8Array(pcm), 4);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(frame.buffer);
    } else {
      this.pending.push(frame.buffer);
      if (this.pending.length > MAX_BUFFERED_FRAMES) {
        this.pending.shift();
        this.droppedWhileOffline++;
      }
    }
  }

  close() {
    this.closedByUser = true;
    this.ws?.close();
    this.ws = null;
    this.sessionId = null;
    this.seq = 0;
    this.pending = [];
  }

  /** Test hook: drop the socket without user intent to exercise reconnect + resume. */
  simulateDrop() {
    this.ws?.close();
  }
}

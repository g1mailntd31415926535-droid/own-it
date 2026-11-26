// Microphone capture -> 16 kHz mono PCM16 frames (100 ms) via AudioWorklet.

export interface CaptureHandle {
  stop: () => void;
  sampleRate: number;
}

export async function listMicrophones(): Promise<MediaDeviceInfo[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === "audioinput");
}

export async function startCapture(
  deviceId: string | undefined,
  onFrame: (pcm: ArrayBuffer) => void,
  onLevel: (rms: number) => void,
): Promise<CaptureHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  // The browser resamples the microphone to the requested context rate.
  const ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
  if (ctx.sampleRate !== 16000) {
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();
    throw new Error(`Browser refused a 16 kHz AudioContext (got ${ctx.sampleRate} Hz)`);
  }
  await ctx.audioWorklet.addModule("/pcm-worklet.js");
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "pcm-worklet");
  node.port.onmessage = (e) => {
    onFrame(e.data.pcm as ArrayBuffer);
    onLevel(e.data.rms as number);
  };
  src.connect(node);
  // keep the graph pulled without audible output
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute).connect(ctx.destination);
  // resume automatically if the OS/browser suspends the context (e.g. device change)
  ctx.onstatechange = () => {
    if (ctx.state === "suspended") ctx.resume().catch(() => undefined);
  };
  return {
    sampleRate: ctx.sampleRate,
    stop: () => {
      node.port.onmessage = null;
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => undefined);
    },
  };
}

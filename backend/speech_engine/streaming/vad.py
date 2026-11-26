"""Stateful streaming Silero VAD (v6 ONNX shipped with faster-whisper; MIT).

faster-whisper's SileroVADModel resets its recurrent state on every call, which is fine for files but not for
a live stream fed in small pieces. This wrapper keeps the LSTM state and 64-sample context between calls.
"""
from __future__ import annotations

import numpy as np

FRAME = 512          # 32 ms at 16 kHz
CONTEXT = 64


class StreamingVAD:
    def __init__(self, threshold: float = 0.5):
        import onnxruntime
        from faster_whisper.vad import get_assets_path
        import os

        opts = onnxruntime.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 1
        opts.log_severity_level = 4
        self.sess = onnxruntime.InferenceSession(os.path.join(get_assets_path(), "silero_vad_v6.onnx"),
                                                 providers=["CPUExecutionProvider"], sess_options=opts)
        self.threshold = threshold
        self.reset()

    def reset(self) -> None:
        self.h = np.zeros((1, 1, 128), dtype=np.float32)
        self.c = np.zeros((1, 1, 128), dtype=np.float32)
        self.ctx = np.zeros(CONTEXT, dtype=np.float32)
        self.pending = np.zeros(0, dtype=np.float32)

    def __call__(self, audio: np.ndarray) -> np.ndarray:
        """Feed any number of samples; returns one speech probability per complete 32 ms frame."""
        buf = np.concatenate([self.pending, audio.astype(np.float32)])
        n = len(buf) // FRAME
        self.pending = buf[n * FRAME:]
        probs = np.empty(n, dtype=np.float32)
        for i in range(n):
            frame = buf[i * FRAME:(i + 1) * FRAME]
            x = np.concatenate([self.ctx, frame])[None, :]
            out, self.h, self.c = self.sess.run(None, {"input": x, "h": self.h, "c": self.c})
            probs[i] = float(np.asarray(out).reshape(-1)[0])
            self.ctx = frame[-CONTEXT:]
        return probs

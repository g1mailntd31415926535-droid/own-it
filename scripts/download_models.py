"""Download all speech/translation models used by the engine into ./models (idempotent)."""
from __future__ import annotations

import argparse
from pathlib import Path

from huggingface_hub import hf_hub_download, snapshot_download

ROOT = Path(__file__).resolve().parents[1]
M = ROOT / "models"

FW = {s: f"Systran/faster-whisper-{s}" for s in ("tiny", "base", "small")}
OV = {s: f"OpenVINO/whisper-{s}-int8-ov" for s in ("tiny", "base", "small")}
GGML = {s: f"ggml-{s}.bin" for s in ("tiny", "base", "small")}
PHO = ("base",)


def main(groups: set[str]) -> None:
    if "fw" in groups:
        for s, repo in FW.items():
            snapshot_download(repo, local_dir=M / "faster-whisper" / s)
            print("ok", repo)
    if "ov" in groups:
        for s, repo in OV.items():
            snapshot_download(repo, local_dir=M / "openvino" / s)
            print("ok", repo)
    if "pho" in groups:
        # VinAI PhoWhisper (BSD-3): Whisper fine-tuned on 844 h Vietnamese. Converted to CTranslate2 INT8 so the
        # faster-whisper engine can load it as model "pho-<size>". Conversion needs torch+transformers (one-time).
        import ctranslate2
        for s in PHO:
            out = M / "faster-whisper" / f"pho-{s}"
            if (out / "model.bin").exists():
                print("exists", out.name)
                continue
            src = snapshot_download(f"vinai/PhoWhisper-{s}")
            ctranslate2.converters.TransformersConverter(
                src, copy_files=["tokenizer.json", "preprocessor_config.json"]
            ).convert(str(out), quantization="int8", force=True)
            print("ok", out)
    if "tts" in groups:
        # Kokoro-82M (Apache-2.0) INT8 ONNX + voice pack, from the kokoro-onnx release (~115 MB total)
        import urllib.request
        d = M / "tts"
        d.mkdir(parents=True, exist_ok=True)
        base = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
        for f in ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin"):
            if not (d / f).exists():
                urllib.request.urlretrieve(base + f, d / f)
            print("ok", f)
    if "ggml" in groups:
        for s, f in GGML.items():
            hf_hub_download("ggerganov/whisper.cpp", f, local_dir=M / "ggml")
            print("ok", f)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--groups", default="fw,ov,tts", help="comma list of fw,ov,tts,pho,ggml")
    main(set(ap.parse_args().groups.split(",")))

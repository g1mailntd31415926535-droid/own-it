"""Write streaming scenarios to data/scenarios/<name>.wav + .json (refs) so external engines (WhisperLiveKit) are
benchmarked on byte-identical audio."""
import json
import sys

import soundfile as sf

from common import ROOT
from streaming_bench import build

out = ROOT / "data" / "scenarios"
out.mkdir(parents=True, exist_ok=True)
for sc in (sys.argv[1] if len(sys.argv) > 1 else "vi,en,mixed").split(","):
    audio, refs, lang = build(sc)
    sf.write(out / f"{sc}.wav", audio, 16000, subtype="PCM_16")
    (out / f"{sc}.json").write_text(json.dumps({"refs": refs, "lang": lang}, ensure_ascii=False), encoding="utf-8")
    print(sc, round(len(audio) / 16000, 1), "s")

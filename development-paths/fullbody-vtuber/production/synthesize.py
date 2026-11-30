"""Generate the packaged greeting with the sherpa-onnx MeloTTS Chinese model."""

import argparse
from pathlib import Path

import sherpa_onnx
import soundfile as sf


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model_directory", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    model = args.model_directory
    vits = sherpa_onnx.OfflineTtsVitsModelConfig(
        model=str(model / "model.onnx"),
        tokens=str(model / "tokens.txt"),
        lexicon=str(model / "lexicon.txt"),
        dict_dir=str(model / "dict"),
    )
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(vits=vits, num_threads=2),
        rule_fsts=str(model / "new_heteronym.fst"),
    )
    audio = sherpa_onnx.OfflineTts(config).generate(
        "你好呀，我是蓝鲸。今天也很高兴见到你。", sid=0, speed=1.04
    )
    sf.write(args.output, audio.samples, audio.sample_rate, subtype="PCM_16")
    print(f"{len(audio.samples)} samples, {audio.sample_rate} Hz, "
          f"{len(audio.samples) / audio.sample_rate:.3f} s")


if __name__ == "__main__":
    main()

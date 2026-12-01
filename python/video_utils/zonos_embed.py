"""A voice fingerprint: ZONOS3-Mini's 192-number speaker embedding of a clip.

Usage:
    python zonos_embed.py spk-encoder.gguf clip.wav

Prints the embedding as a JSON list on one line. Decodes the clip the way ZONOS3 does
(ffmpeg to 44.1 kHz mono; ZONOS3_FFMPEG names the ffmpeg), then runs the MLX speaker encoder.
"""
import json
import sys
from pathlib import Path


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: zonos_embed.py spk-encoder.gguf clip.wav", file=sys.stderr)
        return 2
    from zonos3_mlx.audio_io import decode_pcm
    from zonos3_mlx.models.speaker_encoder import SpeakerEncoder

    encoder, clip = argv
    emb = SpeakerEncoder.load(encoder).embed(decode_pcm(Path(clip).read_bytes()))
    print(json.dumps([float(x) for x in emb.reshape(-1)]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

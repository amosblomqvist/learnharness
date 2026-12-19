#!/bin/bash
# Builds Pocket Reader's voice engine (C++/ONNX, michael) for this machine into ../.build/voice. Needs uv, git, a C++ compiler.
set -euo pipefail
READER="${POCKET_READER:-$HOME/code/pocket-reader}"; OUT="$(cd "$(dirname "$0")/.." && pwd)/.build/voice"
mkdir -p "$OUT" && cd "$OUT"
git -C "$READER" archive origin/main third_party tools models | tar x
uvx --from cmake cmake -S third_party/PocketTTS.cpp -B build -DCMAKE_BUILD_TYPE=Release -DFETCHCONTENT_QUIET=ON
uvx --from cmake cmake --build build --target pocket-tts -j "$(nproc)"
uv venv -q --clear export --python 3.12
uv pip install -q --python export/bin/python --torch-backend cpu "pocket-tts==4.0.1" "tokenizers<1" "torch==2.16.0" "onnx==1.24.0" "onnxruntime==1.32.0" "onnxscript==0.7.2" beartype
PYTHONWARNINGS=ignore export/bin/python -W ignore tools/export_onnx.py --output-dir speech --voices-dir speech/voices --voice michael --no-validate
(cd speech && sha256sum -c ../models/english_2026-10.sha256)
rm -rf export
echo "Voice ready in $OUT"

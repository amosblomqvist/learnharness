# Managed Parakeet dictation model

LearnHarness can run speech recognition on the computer hosting its server, using **NVIDIA Parakeet TDT 0.6B v3**. Audio is sent from the browser to that server only; Parakeet inference does not call a remote transcription provider. With browser-only access from another device, the server, not that device, runs the model.

The model is not bundled with LearnHarness. An explicit download from dictation settings fetches about 670 MB from Hugging Face and installs it under `<learning data>/dictation/models/parakeet-tdt-0.6b-v3-int8`. The download verifies the exact size and SHA-256 of each file before publishing the completed directory. The same settings can cancel a download or remove the installed model. The server runs inference in an isolated child process through sherpa-onnx; the child exits when idle or when the server exits. This is process isolation for reliability, not a sandbox.

## Attribution and licensing

- [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), by NVIDIA, is licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- LearnHarness downloads the [int8 quantized ONNX conversion](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tree/ed5d745623472f97cfc2e6c2916ee248798fc5a8) by the [sherpa-onnx project](https://github.com/k2-fsa/sherpa-onnx), pinned to revision `ed5d745623472f97cfc2e6c2916ee248798fc5a8`. This conversion changes the model's numerical representation and runtime format; LearnHarness does not further modify the downloaded files.
- The [sherpa-onnx runtime](https://github.com/k2-fsa/sherpa-onnx) is licensed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0); LearnHarness uses the npm `sherpa-onnx-node` package version `2.0.1` and its corresponding platform package.
- Those packages include Microsoft's [ONNX Runtime](https://github.com/microsoft/onnxruntime), version 1.28.2, under the MIT License. The license and third-party notices are copied from the [ONNX Runtime binaries used by sherpa-onnx 2.0.1](https://github.com/csukuangfj/onnxruntime-libs/releases/tag/v1.28.2).

The runtime licenses and notices (`sherpa-onnx.txt`, `onnxruntime.txt`, and `onnxruntime-third-party.txt`) are in `docs/licenses/` in the source and the `licenses/` resources directory in the packaged desktop app.

The model's license is separate from LearnHarness's own license.

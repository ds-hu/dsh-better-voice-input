/**
 * Local speech-model catalog: the seven sherpa-onnx families, their downloadable variants
 * and the shared Silero VAD / optional punctuation assets.
 *
 * This module is **data only** — no functions, no Node APIs. It physically lives in
 * `@ds-hu/dsh-bvi-core` so the service can render the local-model settings page without
 * depending on the local component package; its owner is `packages/local`
 * (`@ds-hu/dsh-bvi-local`), which turns `runtime` into the exact sherpa-onnx-node 1.13.8
 * `OfflineRecognizer` / `OnlineRecognizer` configuration literals inside its worker.
 *
 * Conventions:
 * - `files[].relativePath` is the path inside the variant directory (may contain
 *   subdirectories, e.g. `tokenizer/vocab.json`); `files[].name` is its basename.
 * - Per-file sources are pinned HuggingFace revision URLs (`/resolve/<40-char commit>/`);
 *   `mirrorURL` is the same path on `hf-mirror.com`. Archive-only variants (`archive`)
 *   download one zip whose `innerLayout` maps variant-relative paths to archive entry names.
 * - Byte counts and SHA-256 digests are copied verbatim from
 *   `docs/research/local-models.md` (appendix B download matrix and appendix F data);
 *   they must be checked again whenever a variant is added or re-pinned.
 * - `runtime.segmentation` is the derived decode policy from the family sections of that
 *   document: `vad` always uses Silero segmentation, `vad-long` decodes whole recordings up
 *   to 24 s and segments longer ones, `whole` never segments, `streaming` feeds an
 *   `OnlineRecognizer` in 200 ms frames.
 * - `downloadSources` lists the origins a user may pick for an explicit preparation
 *   download; the provider rejects origins it does not advertise.
 * - `streaming: true` is only set on the family whose worker also serves the live
 *   `/stream/*` protocol (X-ASR). The service advertises it and attaches
 *   `provider.bviStreaming`; every other family stays batch-only.
 *
 * @module @ds-hu/dsh-bvi-core/catalog/local
 */

/** Seven local model families, 11 variants: SenseVoice, FunASR Nano, Qwen3-ASR, Parakeet, GigaAM, FireRedASR and X-ASR. */
export const LOCAL_MODELS = [
  {
    "id": "bvi-local-sensevoice",
    "family": "sensevoice",
    "name": {
      "zh": "SenseVoice 本地识别",
      "en": "SenseVoice (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "ja",
      "ko",
      "yue"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ],
    "defaultVariant": "small-int8",
    "runtime": {
      "kind": "offline",
      "threads": 2,
      "vad": "none",
      "segmentation": "vad-long"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1700000000,
      "expectedMemoryBytes": 1200000000,
      "minimumMinutes": 0.3,
      "maximumMinutes": 1.8
    },
    "variants": [
      {
        "id": "small-int8",
        "label": {
          "zh": "Small int8（约 240 MB，轻量）",
          "en": "Small int8 (~240 MB, lightweight)"
        },
        "bytes": 239549735,
        "files": [
          {
            "name": "model.int8.onnx",
            "relativePath": "model.int8.onnx",
            "bytes": 239233841,
            "sha256": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx"
          },
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 315894,
            "sha256": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt"
          }
        ]
      },
      {
        "id": "small-full",
        "label": {
          "zh": "Small fp32（约 938 MB，高精度）",
          "en": "Small fp32 (~938 MB, higher precision)"
        },
        "bytes": 937933072,
        "files": [
          {
            "name": "model.onnx",
            "relativePath": "model.onnx",
            "bytes": 937617178,
            "sha256": "977016bd9c79f9eb343430b5cc305e07ab64d5212dff41b0dcfa1694bee9a8cb",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx"
          },
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 315894,
            "sha256": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt"
          }
        ]
      }
    ]
  },
  {
    "id": "bvi-local-funasr-nano",
    "family": "funasr-nano",
    "name": {
      "zh": "FunASR Nano 本地识别",
      "en": "FunASR Nano (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "ja",
      "yue",
      "ko",
      "vi",
      "id",
      "th",
      "ms",
      "fil",
      "ar",
      "hi",
      "bg",
      "hr",
      "cs",
      "da",
      "nl",
      "et",
      "fi",
      "el",
      "hu",
      "ga",
      "lv",
      "lt",
      "mt",
      "pl",
      "pt",
      "ro",
      "sk",
      "sl",
      "sv"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/funasr-nano/pretrained.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com",
      "https://github.com"
    ],
    "defaultVariant": "nano-int8",
    "runtime": {
      "kind": "offline",
      "threads": 4,
      "vad": "silero",
      "segmentation": "vad"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 2600000000,
      "expectedMemoryBytes": 4000000000,
      "minimumMinutes": 0.7,
      "maximumMinutes": 4.2
    },
    "variants": [
      {
        "id": "nano-int8",
        "label": {
          "zh": "Nano int8（中/英/日，约 1.0 GB）",
          "en": "Nano int8 (zh/en/ja, ~1.0 GB)"
        },
        "bytes": 1009605061,
        "files": [
          {
            "name": "encoder_adaptor.int8.onnx",
            "relativePath": "encoder_adaptor.int8.onnx",
            "bytes": 237792748,
            "sha256": "f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/encoder_adaptor.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/encoder_adaptor.int8.onnx"
          },
          {
            "name": "llm.int8.onnx",
            "relativePath": "llm.int8.onnx",
            "bytes": 600356593,
            "sha256": "dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/llm.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/llm.int8.onnx"
          },
          {
            "name": "embedding.int8.onnx",
            "relativePath": "embedding.int8.onnx",
            "bytes": 155584380,
            "sha256": "95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/embedding.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/embedding.int8.onnx"
          },
          {
            "name": "tokenizer.json",
            "relativePath": "Qwen3-0.6B/tokenizer.json",
            "bytes": 11422654,
            "sha256": "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/tokenizer.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/tokenizer.json"
          },
          {
            "name": "merges.txt",
            "relativePath": "Qwen3-0.6B/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/merges.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/merges.txt"
          },
          {
            "name": "vocab.json",
            "relativePath": "Qwen3-0.6B/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/vocab.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/Qwen3-0.6B/vocab.json"
          }
        ]
      },
      {
        "id": "mlt-int8",
        "label": {
          "zh": "Nano MLT int8（31 语言，约 1.0 GB）",
          "en": "Nano MLT int8 (31 languages, ~1.0 GB)"
        },
        "bytes": 1009603788,
        "files": [
          {
            "name": "encoder_adaptor.int8.onnx",
            "relativePath": "encoder_adaptor.int8.onnx",
            "bytes": 237792749,
            "sha256": "0ccd6c75ffe07d724921fd0787389479c3ae8d84e60f55508f43d87c0f02bc85"
          },
          {
            "name": "llm.int8.onnx",
            "relativePath": "llm.int8.onnx",
            "bytes": 600356593,
            "sha256": "2e54f5d0e7a7147df785a8318d8680a582678f95fb3dfbb5b9aa2d4e55e6ff6c"
          },
          {
            "name": "embedding.int8.onnx",
            "relativePath": "embedding.int8.onnx",
            "bytes": 155583106,
            "sha256": "2eb6f47e9119b0e92cb38caea8d41505d446c7ee829a44f91619498a6ec7594b"
          },
          {
            "name": "tokenizer.json",
            "relativePath": "Qwen3-0.6B/tokenizer.json",
            "bytes": 11422654,
            "sha256": "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"
          },
          {
            "name": "merges.txt",
            "relativePath": "Qwen3-0.6B/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"
          },
          {
            "name": "vocab.json",
            "relativePath": "Qwen3-0.6B/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
          }
        ],
        "archive": {
          "url": "https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-funasr-mlt-nano-int8-2026-03-21.zip",
          "bytes": 757411929,
          "sha256": "2e162c110b3fbf74cd68c015b5fe7e094b1161a43bc90ae1ded34792e42eff41",
          "innerLayout": {
            "encoder_adaptor.int8.onnx": "sherpa-onnx-funasr-nano-int8-2025-12-30/encoder_adaptor.int8.onnx",
            "llm.int8.onnx": "sherpa-onnx-funasr-nano-int8-2025-12-30/llm.int8.onnx",
            "embedding.int8.onnx": "sherpa-onnx-funasr-nano-int8-2025-12-30/embedding.int8.onnx",
            "Qwen3-0.6B/tokenizer.json": "sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/tokenizer.json",
            "Qwen3-0.6B/merges.txt": "sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/merges.txt",
            "Qwen3-0.6B/vocab.json": "sherpa-onnx-funasr-nano-int8-2025-12-30/Qwen3-0.6B/vocab.json"
          }
        }
      }
    ]
  },
  {
    "id": "bvi-local-qwen3-asr",
    "family": "qwen3-asr",
    "name": {
      "zh": "Qwen3-ASR 本地识别",
      "en": "Qwen3-ASR (local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en",
      "yue",
      "ar",
      "de",
      "fr",
      "es",
      "pt",
      "id",
      "it",
      "ko",
      "ru",
      "th",
      "vi",
      "ja",
      "tr",
      "hi",
      "ms",
      "nl",
      "sv",
      "da",
      "fi",
      "pl",
      "cs",
      "fil",
      "fa",
      "el",
      "hu",
      "mk",
      "ro"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/pretrained.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com",
      "https://github.com"
    ],
    "defaultVariant": "qwen3-0.6b-int8",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "silero",
      "segmentation": "vad"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 3900000000,
      "expectedMemoryBytes": 4000000000,
      "minimumMinutes": 0.7,
      "maximumMinutes": 4.1
    },
    "variants": [
      {
        "id": "qwen3-0.6b-int8",
        "label": {
          "zh": "Qwen3-ASR 0.6B int8（多语，约 987 MB）",
          "en": "Qwen3-ASR 0.6B int8 (multilingual, ~987 MB)"
        },
        "bytes": 987015347,
        "files": [
          {
            "name": "conv_frontend.onnx",
            "relativePath": "conv_frontend.onnx",
            "bytes": 44148281,
            "sha256": "d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/conv_frontend.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/conv_frontend.onnx"
          },
          {
            "name": "encoder.int8.onnx",
            "relativePath": "encoder.int8.onnx",
            "bytes": 182491662,
            "sha256": "60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "relativePath": "decoder.int8.onnx",
            "bytes": 755914231,
            "sha256": "4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/decoder.int8.onnx"
          },
          {
            "name": "merges.txt",
            "relativePath": "tokenizer/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/merges.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/merges.txt"
          },
          {
            "name": "vocab.json",
            "relativePath": "tokenizer/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/vocab.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/vocab.json"
          },
          {
            "name": "tokenizer_config.json",
            "relativePath": "tokenizer/tokenizer_config.json",
            "bytes": 12487,
            "sha256": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/tokenizer_config.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/tokenizer/tokenizer_config.json"
          }
        ]
      },
      {
        "id": "qwen3-1.7b-int8",
        "label": {
          "zh": "Qwen3-ASR 1.7B int8（多语，约 2.4 GB）",
          "en": "Qwen3-ASR 1.7B int8 (multilingual, ~2.4 GB)"
        },
        "bytes": 2403854863,
        "files": [
          {
            "name": "conv_frontend.onnx",
            "relativePath": "conv_frontend.onnx",
            "bytes": 48080441,
            "sha256": "3cb27a9fe94d95c938e476f2012b21aba2ec0bfceef33b0e58acd208946bafdd"
          },
          {
            "name": "encoder.int8.onnx",
            "relativePath": "encoder.int8.onnx",
            "bytes": 314222162,
            "sha256": "a5deedae034ece715de8ed204378d8c77f889af3a60c2566581135e84cced7cd"
          },
          {
            "name": "decoder.int8.onnx",
            "relativePath": "decoder.int8.onnx",
            "bytes": 2037091087,
            "sha256": "41eafdf582b124c5fb050a59ca3331a6ec62db0d5ce35d456e9f999f7e6ad042"
          },
          {
            "name": "merges.txt",
            "relativePath": "tokenizer/merges.txt",
            "bytes": 1671853,
            "sha256": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"
          },
          {
            "name": "vocab.json",
            "relativePath": "tokenizer/vocab.json",
            "bytes": 2776833,
            "sha256": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
          },
          {
            "name": "tokenizer_config.json",
            "relativePath": "tokenizer/tokenizer_config.json",
            "bytes": 12487,
            "sha256": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"
          }
        ],
        "archive": {
          "url": "https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-qwen3-asr-1.7B-int8-2026-08-04.zip",
          "bytes": 2065065691,
          "sha256": "785d5fbed4c1aeb4d68b9ba6fc43564f4887aef21acb7b5482e23d37dbb3af1a",
          "innerLayout": {
            "conv_frontend.onnx": "sherpa-onnx-qwen3-asr-1.7B-int8/conv_frontend.onnx",
            "encoder.int8.onnx": "sherpa-onnx-qwen3-asr-1.7B-int8/encoder.int8.onnx",
            "decoder.int8.onnx": "sherpa-onnx-qwen3-asr-1.7B-int8/decoder.int8.onnx",
            "tokenizer/merges.txt": "sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/merges.txt",
            "tokenizer/vocab.json": "sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/vocab.json",
            "tokenizer/tokenizer_config.json": "sherpa-onnx-qwen3-asr-1.7B-int8/tokenizer/tokenizer_config.json"
          }
        }
      }
    ]
  },
  {
    "id": "bvi-local-parakeet",
    "family": "parakeet",
    "name": {
      "zh": "Parakeet TDT 本地识别",
      "en": "Parakeet TDT (local)"
    },
    "location": "host-local",
    "languages": [
      "auto"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/nemo/parakeet-tdt-0.6b-v3.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ],
    "defaultVariant": "0.6b-v3-int8",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "none",
      "segmentation": "whole"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1900000000,
      "expectedMemoryBytes": 2000000000,
      "minimumMinutes": 0.6,
      "maximumMinutes": 3.1
    },
    "variants": [
      {
        "id": "0.6b-v2-int8",
        "label": {
          "zh": "Parakeet TDT 0.6B v2 int8（英语）",
          "en": "Parakeet TDT 0.6B v2 int8 (English)"
        },
        "bytes": 661288526,
        "files": [
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 9384,
            "sha256": "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "relativePath": "encoder.int8.onnx",
            "bytes": 652282309,
            "sha256": "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "relativePath": "decoder.int8.onnx",
            "bytes": 7257753,
            "sha256": "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/decoder.int8.onnx"
          },
          {
            "name": "joiner.int8.onnx",
            "relativePath": "joiner.int8.onnx",
            "bytes": 1739080,
            "sha256": "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/joiner.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/joiner.int8.onnx"
          }
        ]
      },
      {
        "id": "0.6b-v3-int8",
        "label": {
          "zh": "Parakeet TDT 0.6B v3 int8（欧洲多语）",
          "en": "Parakeet TDT 0.6B v3 int8 (European languages)"
        },
        "bytes": 670576784,
        "files": [
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 93939,
            "sha256": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "relativePath": "encoder.int8.onnx",
            "bytes": 652282294,
            "sha256": "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/encoder.int8.onnx"
          },
          {
            "name": "decoder.int8.onnx",
            "relativePath": "decoder.int8.onnx",
            "bytes": 11845274,
            "sha256": "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/decoder.int8.onnx"
          },
          {
            "name": "joiner.int8.onnx",
            "relativePath": "joiner.int8.onnx",
            "bytes": 6355277,
            "sha256": "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8/joiner.int8.onnx"
          }
        ]
      }
    ]
  },
  {
    "id": "bvi-local-giga-am",
    "family": "giga-am",
    "name": {
      "zh": "GigaAM v3 俄语本地识别",
      "en": "GigaAM v3 (Russian, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "ru"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/nemo/giga-am.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ],
    "defaultVariant": "giga-v3",
    "runtime": {
      "kind": "offline",
      "threads": 3,
      "vad": "silero",
      "segmentation": "vad"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 800000000,
      "expectedMemoryBytes": 1400000000,
      "minimumMinutes": 0.3,
      "maximumMinutes": 1.7
    },
    "variants": [
      {
        "id": "giga-v3",
        "label": {
          "zh": "GigaAM v3 俄语（含标点）",
          "en": "GigaAM v3 Russian (punctuation)"
        },
        "bytes": 231897202,
        "files": [
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 13354,
            "sha256": "39abae20e692998290c574e606f11a9edef2902a1995463fcff63d1490cf22b7",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/tokens.txt"
          },
          {
            "name": "encoder.int8.onnx",
            "relativePath": "encoder.int8.onnx",
            "bytes": 224570820,
            "sha256": "369f35a71bf288d3b8e0391fabd8dba5f2314088d440bca474056b7b4b6e66bf",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/encoder.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/encoder.int8.onnx"
          },
          {
            "name": "decoder.onnx",
            "relativePath": "decoder.onnx",
            "bytes": 4600132,
            "sha256": "38fc7475443ea2a26f63211ca350f73ac50fff824ab7a3876ee2bd610c53bbc4",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/decoder.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/decoder.onnx"
          },
          {
            "name": "joiner.onnx",
            "relativePath": "joiner.onnx",
            "bytes": 2712896,
            "sha256": "602ff7017a93311aad34df1437c8d7f49911353c13d6eae7a6ee7b041339465c",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/joiner.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-nemo-transducer-punct-giga-am-v3-russian-2025-12-16/resolve/a6039be7cee829a9044a69ac0ebaf1c191217c97/joiner.onnx"
          }
        ]
      }
    ]
  },
  {
    "id": "bvi-local-firered-asr",
    "family": "firered-asr",
    "name": {
      "zh": "FireRedASR2 中英本地识别",
      "en": "FireRedASR2 (zh+en, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/FireRedAsr/pretrained.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ],
    "defaultVariant": "ctc-int8",
    "runtime": {
      "kind": "offline",
      "threads": 2,
      "vad": "none",
      "segmentation": "vad-long"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1300000000,
      "expectedMemoryBytes": 2400000000,
      "minimumMinutes": 0.6,
      "maximumMinutes": 3.5
    },
    "variants": [
      {
        "id": "ctc-int8",
        "label": {
          "zh": "FireRedASR2 CTC 中英 int8",
          "en": "FireRedASR2 CTC zh+en int8"
        },
        "bytes": 775940592,
        "files": [
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 79172,
            "sha256": "1bc613de2112d257e61a349c3e72d1b1a9cf19c33d3ca954197ad2171e5ea07b",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/tokens.txt"
          },
          {
            "name": "model.int8.onnx",
            "relativePath": "model.int8.onnx",
            "bytes": 775861420,
            "sha256": "ca3dbabd82170110cc0b343c2890866d449984bc9cd92b9a18371ff80a81bb99",
            "url": "https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/model.int8.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25/resolve/423be1acfdc5d8aaa5a485fb6263fe4ea8570b06/model.int8.onnx"
          }
        ]
      }
    ]
  },
  {
    "id": "bvi-local-x-asr",
    "family": "x-asr",
    "name": {
      "zh": "X-ASR 中英流式本地识别",
      "en": "X-ASR streaming (zh+en, local)"
    },
    "location": "host-local",
    "languages": [
      "auto",
      "zh",
      "en"
    ],
    "docs": "https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ],
    "defaultVariant": "x-asr-480ms",
    "streaming": true,
    "runtime": {
      "kind": "online",
      "threads": 2,
      "vad": "none",
      "segmentation": "streaming"
    },
    "setupEstimate": {
      "recommendedDiskBytes": 1200000000,
      "expectedMemoryBytes": 2200000000,
      "minimumMinutes": 0.5,
      "maximumMinutes": 3
    },
    "variants": [
      {
        "id": "x-asr-480ms",
        "label": {
          "zh": "X-ASR 480ms 中英流式（fp32）",
          "en": "X-ASR 480ms streaming zh+en (fp32)"
        },
        "bytes": 614596718,
        "files": [
          {
            "name": "tokens.txt",
            "relativePath": "tokens.txt",
            "bytes": 58806,
            "sha256": "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/tokens.txt",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/tokens.txt"
          },
          {
            "name": "encoder-480ms.onnx",
            "relativePath": "encoder-480ms.onnx",
            "bytes": 592968361,
            "sha256": "0c3454033d249081df124ddcd7adaf3deca07d0b999b26f2ee5d2475d37abc74",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/encoder-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/encoder-480ms.onnx"
          },
          {
            "name": "decoder-480ms.onnx",
            "relativePath": "decoder-480ms.onnx",
            "bytes": 11309084,
            "sha256": "3658368d274a5d5fd39a7ac20c46bed0ad9cfea1f0feddef30d5d89797c1f499",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/decoder-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/decoder-480ms.onnx"
          },
          {
            "name": "joiner-480ms.onnx",
            "relativePath": "joiner-480ms.onnx",
            "bytes": 10260467,
            "sha256": "03781c98165a2385024c9cecdd2b6b13310d81db23a62c7da420782c2915cf81",
            "url": "https://huggingface.co/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/joiner-480ms.onnx",
            "mirrorURL": "https://hf-mirror.com/GilgameshWind/X-ASR-zh-en/resolve/689ff18c584d29910da37b6fe904db0c1489c9d1/deployment/models/chunk-480ms-model/joiner-480ms.onnx"
          }
        ]
      }
    ]
  }
]

/** Assets shared by several families: the Silero VAD model and the optional CT-Transformer punctuation model. */
export const SHARED_ASSETS = {
  "vad": {
    "name": "silero_vad.onnx",
    "bytes": 1807522,
    "sha256": "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28",
    "url": "https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx",
    "mirrorURL": "https://hf-mirror.com/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx",
    "downloadSources": [
      "https://huggingface.co",
      "https://hf-mirror.com"
    ]
  },
  "punctuation": {
    "defaultVariant": "punct-int8",
    "variants": [
      {
        "id": "punct-int8",
        "label": {
          "zh": "CT-Transformer 中英标点 int8（约 80 MB）",
          "en": "CT-Transformer zh+en punctuation int8 (~80 MB)"
        },
        "bytes": 79726678,
        "files": [
          {
            "name": "model.int8.onnx",
            "relativePath": "model.int8.onnx",
            "bytes": 75519198,
            "sha256": "65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1"
          },
          {
            "name": "tokens.json",
            "relativePath": "tokens.json",
            "bytes": 4207480,
            "sha256": "c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3"
          }
        ],
        "archive": {
          "url": "https://github.com/BryceWG/BiBi-Keyboard/releases/download/models/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.zip",
          "bytes": 62029226,
          "sha256": "3b5e433908e8a9837ceb6a86d3f8d2454d4ea149531d2c92c90a2b92a87f427d",
          "innerLayout": {
            "model.int8.onnx": "sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/model.int8.onnx",
            "tokens.json": "sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/tokens.json"
          }
        }
      },
      {
        "id": "punct-fp32",
        "label": {
          "zh": "CT-Transformer 中英标点 fp32（约 299 MB）",
          "en": "CT-Transformer zh+en punctuation fp32 (~299 MB)"
        },
        "bytes": 298579999,
        "files": [
          {
            "name": "model.onnx",
            "relativePath": "model.onnx",
            "bytes": 294372519,
            "sha256": "e93593a6dbd69a07f8734ef269dbe861a379755f8d1c8354719432116f2c44bd",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/model.onnx",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/model.onnx"
          },
          {
            "name": "tokens.json",
            "relativePath": "tokens.json",
            "bytes": 4207480,
            "sha256": "c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3",
            "url": "https://huggingface.co/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/tokens.json",
            "mirrorURL": "https://hf-mirror.com/csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12/resolve/432aeba669265e7aeb06b9359753419683b38597/tokens.json"
          }
        ]
      }
    ]
  }
}

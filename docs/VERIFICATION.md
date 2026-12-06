# Verification record

This project never runs builds, tests, linters or browsers on a development laptop. CI is the
only verifier; this file records what the gates actually proved for the release, with links to the
workflow runs. The repository is public, so every link is reproducible.

## Quality gate

`.github/workflows/ci.yml` runs `npm ci && npm run check` (eslint + `node --test`) on Node 20 and
Node 22, then verifies the exact file list each package would publish
(`scripts/verify-packages.mjs`). The release workflow repeats the gate on the tagged tree before
publishing.

- Latest green run on `main`: see the [CI runs](https://github.com/ds-hu/dsh-better-voice-input/actions/workflows/ci.yml).
- Test suites: core config store / WAV / HTTP / cloud provider factory, 14 cloud wire-format
  adapters against recorded responses, service API and host routes against a fake speech registry,
  local catalog / downloads / zip extraction / provider preparation / worker protocol, both
  browser entries in a `vm` React harness, plus a cross-component test that holds the
  21-provider, release-order and documentation contracts together.

## Local models — real download and inference

`.github/workflows/local-models-smoke.yml` is a manual workflow that downloads a pinned model,
spawns the real worker process with `sherpa-onnx-node`, and transcribes the same speech sample. It
is the acceptance test for everything the unit tests cannot cover. **All eleven catalog variants
passed** before `v0.1.0`:

| Variant | Workflow run | Transcript | Inference |
| --- | --- | --- | --- |
| sensevoice / small-int8 | [47617128571](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617128571) | 开放时间早上9点至下午5点。 | 0.73 s |
| sensevoice / small-full | [47617357697](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617357697) | 开放时间早上9点至下午5点。 | 0.56 s |
| funasr-nano / nano-int8 | [47617223657](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617223657) | 开放时间早上九点至下午五点 | 3.19 s |
| funasr-nano / mlt-int8 (zip source) | [47617347277](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617347277) | 开饭时间早上九点至下午五点。 | 4.48 s |
| qwen3-asr / qwen3-0.6b-int8 | [47617230146](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617230146) | 开放时间：早上九点至下午五点。 | 2.59 s |
| qwen3-asr / qwen3-1.7b-int8 (zip source) | [47617350807](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617350807) | 开饭时间早上九点至下午五点。 | 4.64 s |
| parakeet / 0.6b-v3-int8 | [47617236124](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617236124) | (English model on the Chinese sample — pipeline check) | 1.90 s |
| parakeet / 0.6b-v2-int8 | [47617354218](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617354218) | (English model on the Chinese sample — pipeline check) | 1.36 s |
| giga-am / giga-v3 | [47617241954](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617241954) | (Russian model on the Chinese sample — pipeline check) | 1.09 s |
| firered-asr / ctc-int8 | [47617247666](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617247666) | 开放时间早上九点至下午五点 | 2.37 s |
| x-asr / x-asr-480ms (streaming) | [47617254289](https://github.com/ds-hu/dsh-better-voice-input/actions/runs/47617254289) | 开放时间早上九点至下午五点 | 1.17 s |

Sample: the 5.59 s Chinese test clip shipped upstream with the SenseVoice model; a fresh cache
download was verified file by file against the pinned SHA-256 digests on each run (including the
zip-archive sources for `mlt-int8` and `qwen3-1.7b-int8`). The sensevoice run that first exercised
the download path also caught a real provisioning bug — a missing `Content-Length` header was
treated as zero — which is fixed and covered by a unit test.

## What is not verified end-to-end

- **Cloud vendors** are implemented against their public HTTP APIs but were not called with real
  credentials (no vendor account is part of this repository). Wire formats and response parsing are
  unit-tested against documented response shapes; a live call is the first thing to try when a
  vendor changes its API.
- **The Web GUI integration** (slot rendering, the overlay's real-browser visuals, and the
  settings page styling) is exercised through a `vm` React harness and the official slot contract,
  not in a browser session, because this repository does not run browsers in CI.
- **Real audio capture** (microphone → WAV → service) is covered by unit tests of the gesture,
  encoder and HTTP layers; it needs a user's browser and microphone to be observed.

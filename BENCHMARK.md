# Minna benchmark, v0

Minna is the public name of the prototype called Jarvis; the app and the code still use that name, and
every measurement below was made with it.

How fast a 0.8B tool-calling model runs inside a real voice agent, on the phones people own. Measured
with the app itself, not a standalone harness: the numbers include the prompt, the tool definitions and
the agent loop.

## Devices

| Device | Chip | RAM | Where BotPsy runs | QVAC SDK |
|---|---|---|---|---|
| iPhone 13 | Apple A15 | 4 GB | GPU (Metal), all layers forced | 0.24.0 |
| Solana Seeker (Android 16) | MediaTek Dimensity 7300, 4 big + 4 small cores, Mali GPU | 7.3 GB reported to apps [S5], 7.5 GB [S7] | CPU, 4 threads on the big cores | 0.24.0 |
| Mac (reference) | Apple M5 Max | | GPU (Metal) | 0.23 |

Model for every row unless said otherwise: BotPsy 0.8B, `botpsy-0.8b-q4_k_m-imat.gguf` (529 MB).

## 1. BotPsy speed per device

| Device | Setting | Prompt reading, tokens/s | Writing, tokens/s (short context) | Writing inside a real request, tokens/s | First token | Memory | Date | Source |
|---|---|---|---|---|---|---|---|---|
| iPhone 13 | SDK default placement ("fit") | | 22 | | | about 350 MB footprint | 2026-11-17 | [S1] |
| iPhone 13 | GPU forced (`gpu_layers: 99`) | about 200 | 44 | | 0.13 to 1.3 s with the prompt primed; about 10 s without (2,000 prompt tokens) | about 350 MB footprint | 2026-11-17 | [S1], [S2] |
| iPhone 13 | GPU forced, app build of 26 Nov | | 41 to 42 | 25 to 27 | | | 2026-11-26 | [S3] |
| iPhone 13 | GPU forced, LLM + speech in + speech out all resident | | 8 (under memory pressure, then killed by iOS) | | | 1.1 GB resident + about 0.9 GB wired GPU memory | 2026-11-17 | [S1], [S2] |
| Seeker | CPU, default threads (all 8 cores) | | 12.3 | | | | 2026-11-18 | [S5] |
| Seeker | CPU, 4 threads on the big cores | | 17.9 to 20.4 | | | 1.56 GB app memory with BotPsy (measured 11-17) | 2026-11-18 | [S5] |
| Seeker | CPU, 4 threads, bench (3,613-token prompt, 3 runs) | 129 (127 to 131) | 18.7 (17.5 to 19.7) | 13.7 (13.1 to 14.2) | | | 2026-11-25 | [S7] |
| Seeker | same, Q4_0 weights (own quant, not published) | 151 (148 to 152) | 21.8 (19.6 to 24.4) | 16.2 (14.4 to 17.3) | | | 2026-11-25 | [S7] |
| Seeker | same, Q8_0 weights | | 8 to 10 (Q4_K_M: 12 in the same test) | | | about 550 MB more than Q4_K_M | 2026-11-17 | [S5] |
| Seeker | GPU (Vulkan on Mali) | prompt read in 78 s, against 16 s on the CPU | about 7, against about 14 on the CPU | | | 1.8 GB app memory, against 1.56 GB on the CPU | 2026-11-17 | [S5] |
| Mac M5 Max | default | | about 300 | | | | 2026-11-26 or earlier | [S3] |

Notes:

- The Q8_0 and Vulkan rows were measured before the thread fix of 18 Nov, at the SDK default thread count.
- On the Seeker, writing speed for the same setting varied by 15 to 25% between two runs (the phone was
  not cooled between runs) [S7]. Read only differences larger than that.
- On the iPhone, the free-memory figure iOS reports (`os_proc_available_memory`) said 1.3 GB free when
  the app was killed for lack of memory [S1]. On 4 GB, only the LLM stays loaded; the other models load
  on demand.

## 2. Launch and request time

| Device | Measure | Value | Date | Source |
|---|---|---|---|---|
| iPhone 13 | Prompt priming at launch | 6.2 to 7.0 s | 2026-11-26 | [S3] |
| iPhone 13 | Simple question, end to end | 0.5 s | 2026-11-27 | [S4] |
| iPhone 13 | Contact lookup | 3.6 s | 2026-11-26 | [S3] |
| iPhone 13 | Weather | 5.8 to 6.2 s | 2026-11-26 | [S3] |
| iPhone 13 | Calendar | 6.6 to 6.7 s | 2026-11-26 | [S3] |
| iPhone 13 | Walking time to the nearest pharmacy | 12.0 to 12.6 s | 2026-11-26 | [S3] |
| iPhone 13 | Six email questions, answered by code | 0.1 to 1.5 s (before: 13.7 to 36.2 s through the model) | 2026-11-27 | [S4] |
| Seeker | Prompt reading at launch, full prompt | 28.3 s | 2026-11-25 | [S7] |
| Seeker | Launch with the primed prompt read back from disk | 5.3 s (before: 25 s) | 2026-11-26 | [S3] |
| Seeker | Simple question, end to end | 1.5 s | 2026-11-27 | [S4] |
| Seeker | Weather here, contact, calendar (answered by code) | 0.06 s, 0.3 s, 0.06 s | 2026-11-26 | [S3] |
| Seeker | Walking time to the nearest pharmacy (answered by code) | 2.4 to 2.7 s | 2026-11-26 | [S3] |
| Seeker | A question the model answers | 5.5 to 5.7 s | 2026-11-26 | [S3] |
| Seeker | Mean request, four fixed requests, no code routing, Q4_K_M | 13.9 s (13.1 to 14.5) | 2026-11-25 | [S7] |
| Seeker | Email questions answered by code | 1.2 to 3.4 s | 2026-11-27 | [S4] |
| Mac M5 Max | 137 dev-set requests, BotPsy + Qwen3.5 4B writer | median 1.6 s, p95 5.3 s | 2026-11-18 | [S6] |

## 3. Other models on the phone

| Model | Device | Measure | Value | Date | Source |
|---|---|---|---|---|---|
| TranscribePsy 250M (speech to text) | Seeker, CPU | load; transcribe 5.1 s of speech | 1.5 s; 0.47 s | 2026-11-17 | [S5] |
| TranscribePsy 250M | iPhone 13 | load on demand, warm / cold | 2.4 s / 15.7 s | 2026-11-26 | [S3] |
| TranscribePsy2 250M (speech to text, Q8_0 from Hugging Face) | Seeker, CPU | first load with download; transcribe 5.1 s of speech | 21 s; 0.38 s | 2026-12-16 | [S8] |
| Supertonic (text to speech) | Seeker, CPU | load; make 5.1 s of speech | 1 s; 3.2 s | 2026-11-17 | [S5] |
| Supertonic | iPhone 13, GPU | make 5 s of speech | about 1 s | 2026-11-17 | [S2] |
| Supertonic | iPhone 13 | load on demand, warm | 2.0 to 2.6 s | 2026-11-26 | [S3] |
| VisionPsy (photo question) | iPhone 13 | per photo | about 23 s | 2026-11-26 | [S3] |
| VisionPsy (photo question) | Seeker, CPU | per photo | about 45 s | 2026-11-26 | [S3] |
| SDXS (picture) | iPhone 13, Neural Engine | per request | 17 to 24 s | 2026-11-26 | [S3] |
| SDXS (picture) | Seeker, CPU, 8 threads | per picture | 26.7 s | 2026-11-18 | [S5] |
| All four models resident | Seeker | memory | 2.3 GB of 7.3 GB | 2026-11-17 | [S5] |

## 4. Peer to peer (friends' agents)

| Measure | Value | Date | Source |
|---|---|---|---|
| "Is Alex free tomorrow at 3 pm?", answered by the friend's phone | 22 to 66 ms | 2026-11-27 | [S4] |
| Same, Seeker | 33 to 67 ms | 2026-11-18 | [S3] |
| iPhone launch until a friend shows online | 3.9 s (before: 7.3 s) | 2026-11-27 | [S4] |
| Seeker launch until P2P is up | 4.8 s (before: 9.5 s) | 2026-11-27 | [S4] |

## Not measured yet

- Time to first token on the Seeker inside a request (the bench logs it per step; the summary files are not kept).
- Memory on the Mac, and BotPsy prompt-reading speed on the Mac.
- Battery use per request on either phone.
- Any phone other than these two.

## How to reproduce

- Seeker: `eval/android-llm-bench.sh` (one app launch per engine setting, `REPEAT=2`; the app's
  `--bench=llm` mode decodes twice, then runs four fixed requests with no history), summarised by
  `eval/llm-bench-report.py`. `eval/android-speed.sh` times six typed look-ups.
- Mac: `node eval/run.mjs` writes per-request times to `eval/results/`.
- iPhone: the app's probe mode, launched with `xcrun devicectl device process launch`, writes timings to
  its own log. No script for it in this repo yet.


## Sources

Sources S1 to S5 are my own working notes and status pages from the days of the measurements. They are
not part of this repository; the numbers are copied from them with their dates.

- [S1] iPhone 13 test notes, first day of the phone build, 2026-11-17.
- [S2] iPhone 13 memory notes, measured 2026-11-17.
- [S3] Project status page, updated 2026-11-26 (the iPhone and Seeker builds of that day).
- [S4] Project status page, 2026-11-27.
- [S5] Android notes on the Seeker: "Measured on the Seeker" (2026-11-17), threads (2026-11-18), app size.
- [S6] Mac dev-set run of 2026-11-18 (`node eval/run.mjs`, result file in `eval/results/`, not committed):
  128 of 137 passed, median and p95 computed from its per-request times.
- [S7] Seeker LLM bench of 2026-11-25: `eval/android-llm-bench.sh`, summarised by `eval/llm-bench-report.py`.
- [S8] Seeker launch self-test of 2026-12-16 (`--probe`): FEATURE and PROBE lines of the app log.

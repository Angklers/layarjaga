# LayarJaga ◉

**An offline scam-screen sentinel powered by the local VisionPsy2 model.**
It reads your screen on-device, spots seed-phrase and wallet-drainer traps,
boxes the exact dangerous element, and warns you *before* you click.
No screenshot ever leaves your machine.

Built for the **VisionPsy Hackathon** (DoraHacks) — Best GUI/Grounding Agent track.
Submission window: 11–17 Jan 2027.

## Status: mock prototype (honest edition)

The official VisionPsy2/QVAC model and example links returned **404 when
checked on 24 Dec 2026**, so this prototype is built around a mock adapter:

- ✅ Demo UI with matched safe/risky sample screens and grounding overlay
- ✅ Policy layer (warn vs stay silent; lower threshold for seed-phrase traps)
- ✅ Capture pipeline: upload / paste screenshot, watch-my-screen
- ✅ Matched-pair evaluation harness with reproducible synthetic dataset
- ✅ Tests (`node tests/core.test.js`)
- ⏳ VisionPsy2 inference — one-file swap in `src/adapters.js` once the
  model is publicly reachable (local llama.cpp / Transformers sidecar)

**Mock numbers are never reported as model results.** The mock adapter
refuses to fake detections on arbitrary screenshots and returns
`model_not_connected` instead.

## Why matched pairs?

Aggregate accuracy hides the failure mode that kills screen agents: crying
wolf on safe screens. LayarJaga is evaluated on *matched safe/risky twins* —
same layout and branding, one harmless, one a trap. A pair passes only if
the safe twin stays silent **and** the risky twin warns with a grounding hit
(predicted box centre inside the ground-truth box). Holdout is split by
template, so test layouts are never used for tuning.

## Run it

No build step, no dependencies, no network calls.

```bash
# UI (any static server, or just open index.html)
python3 -m http.server 8000
# then visit http://localhost:8000

# Tests
node tests/core.test.js

# Mock evaluation table
node eval/run-eval.js
```

## Architecture

```
capture (upload / paste / screen-share, all local)
  -> adapter.analyzeImage()        src/adapters.js  (mock | visionpsy2)
  -> policy: warn or stay silent   src/core.js      (thresholds per trap class)
  -> overlay: box + one-line reason index.html
eval: matched-pair dataset + metrics src/core.js + eval/run-eval.js
```

Trap classes: `seed_phrase_request`, `wallet_drainer_connect`,
`fake_support`, `fake_giveaway`.

## Roadmap to submission

1. Wire `VisionPsy2Adapter` to the local model when links go live.
2. Replace synthetic sample screens with rendered screenshot dataset;
   keep matched-pair protocol and template holdout.
3. Report real metrics (pair pass, false positives, grounding hit,
   CPU latency) — including the ugly ones.
4. Two-minute demo: safe twin silence → risky twin boxed → network-off
   freeze frame with real local latency → three more traps → eval table.

## Privacy

Everything runs locally. Screenshots are never uploaded, there is no
account, no analytics, and no cloud inference — that is the point:
checking a wallet screen should not require trusting a server with it.

Sample screens in this prototype are synthetic; no real wallet, brand
assets, or user data are used.

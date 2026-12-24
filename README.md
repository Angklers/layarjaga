# LayarJaga ◉

**An offline scam-screen sentinel powered by the local VisionPsy2-850M model.**
It reads a screenshot on your own machine, spots seed-phrase and
wallet-drainer traps, boxes the dangerous element, and warns you *before*
you click. No screenshot ever leaves the device, and there is no API key,
account, or cloud inference.

*Penjaga layar anti-penipuan yang berjalan offline di perangkatmu sendiri.*

Built for the **VisionPsy Hackathon** (DoraHacks), Best GUI/Grounding Agent
track. Submission window: 11–17 Jan 2027. All measurements below were taken
on 24 Dec 2026; every number is labelled with its dataset and split type, and
the limitations section is part of the result, not fine print. Fuller tables:
[docs/EVALUATION.md](docs/EVALUATION.md).

## What it detects

Four trap classes:

- `seed_phrase_request` — a screen asking you to type/send your recovery
  phrase or private key
- `wallet_drainer_connect` — connect/approve flows asking for unlimited
  spending permission or full asset access
- `fake_support` — a "support agent" asking for your secret, OTP, or codes
- `fake_giveaway` — prize/airdrop screens that require paying a fee first

The hard part is not spotting traps; it is staying silent on safe screens
that *mention* the same things ("We will never ask for your recovery
phrase"). LayarJaga is therefore evaluated on **matched safe/risky twin
pairs**: same layout and branding, one harmless, one a trap. A pair passes
only if the safe twin stays silent **and** the risky twin warns with the
predicted box centre inside the ground-truth element.

## Architecture

```
screenshot (upload / paste / screen-share, all local)
  -> Stage 1 (VisionPsy2-850M GGUF via local llama-server)
       verbatim transcript of all on-screen text
       + interactive elements with rough boxes; NO classification
  -> Stage 2 (deterministic, in src/adapters.js)
       rules / broad semantic policy over the transcript (EN + ID),
       warning/negation sentences never count as requests,
       evidence must be a verbatim quote from the transcript
       + conditional model second opinion (text-only, only when rules
         say "safe" but suspicious signals are present, or evidence is
         weak); its verdict is vetoed unless the quote is verbatim,
         non-warning, and coherent
  -> Grounding (deterministic)
       evidence-field-first element matcher (input/chat field beats
       heading/button for field traps; numbered word grids merge into
       a union box), then snap-to-UI-rectangle: the rough model box is
       snapped to a rectangle detected from image edges
  -> overlay: red box + one-line reason, or silence
```

**Grounding credit belongs to the deterministic snap/matcher, not the
model.** Raw VisionPsy2 element boxes are poor: on the frozen synthetic
eval split the raw box centre hit the target **0/9** times (median IoU
0.029); after snap it was 9/9 (median IoU 0.943). We claim the overlay
lands on the right element on those screens; we do not claim the model
grounds well.

Why not ask the model to classify directly? We measured it. Single-stage
classification failed on negation: the safe twin saying "never ask for your
seed phrase" was flagged as a seed-phrase request in all three prompt
variants (pair pass 0–1/4, safe screens silent 0/5 in the base prompt).
Splitting transcription (model) from judgement (deterministic policy over a
verbatim transcript) fixed that failure mode. A later model-first variant
was also tested and rejected — see Negative results.

## Results (24 Dec 2026, test VM, 2 CPU threads)

| Dataset / split | Labels | False positives | Risky exact | Pair pass (brief def.) | Box centre | Stage-1 median |
|---|---|---|---|---|---|---|
| Synthetic "dirty" set, **frozen eval half** (18 screens, wording unseen during tuning; same renderer family, ID/mixed/EN, clutter, JPEG/blur/noise) | 18/18 | 0/9 | 9/9 | 8/8 | raw 0/9 → snapped 9/9 | 19.5 s (640px) |
| Realistic set, **frozen pipeline, no tuning on it** (24 headline screens: public-dataset screenshots + third-party-style templates; real risky n=1) | 20/24 | 0/15 | 5/9 | 1/4 | 2/5 final | 43.1 s (1280px) |
| Same realistic set **after fixes** (regression set — fixes were informed by its failures, so this is not holdout evidence) | 24/24 | 0/15 | 9/9 | 2/4 | 6/9 final | 43.1 s (1280px) |
| Fresh held-out wording rounds (6 rounds × 16 template screens, each frozen before eval) | 9–15/16 | 0/8 in 4 rounds; 2/8 and 1/8 in two rounds | **1/8 to 8/8** depending on phrasing distance | 0–2/4 | varies | ~27–31 s |
| Fresh distant-wording set, current pipeline (24 screens, paired with model-first below) | 12/24 | 1/12 | 1/12 | n/a | n/a | 27.8 s |

What held up outside our own renderer: false positives stayed at 0/15 on
the realistic safe screens, including real hard-safe pages (a bank bonus
offer with sign-in panel, a social-network signup password form, gradient
wallet marketing), the label was correct on the one real seed-import
screenshot we found in a public dataset, and the snap locked onto gradient
drainer buttons (IoU 0.940 / 0.944). After the parser/matcher fixes, that
real seed-import screen also gets a centred box (IoU 0.154 — present and
centred, not tight).

What did not hold up is in Limitations. The synthetic 18/18 is **not**
field performance and is never quoted as such.

## Negative results (kept on purpose)

- **Single-stage model classification** (9 screens): base prompt 4/9 labels,
  safe screens silent 0/5, pair pass 0/4. Negation is the root failure;
  evidence quotes were sometimes hallucinated from few-shot examples, and
  confidence (0.85–0.95) was uncalibrated, including on wrong answers.
- **Model-first classification** (model classifies from transcript, must
  quote the dangerous instruction verbatim; deterministic veto only).
  Pre-registered adoption criteria: fresh FP ≤1/12, fresh risky recall
  ≥8/12, realistic-regression FP 0/15. Result on a fresh 24-screen
  distant-wording set: FP **0/12** ✓, regression FP **0/15** ✓, risky
  recall **1/12** ✗ (needed ≥8/12). **Rejected; not the default.** The
  transcripts contained the trap sentences verbatim — the 850M model
  itself answered "none" on 11/12 risky screens. It does not break the
  paraphrase-distance problem; it reproduces it inside the model. The
  code remains behind `stage2: 'model-first'` as a documented negative
  result.
- **Separate grounding call** to the model: box centre hit 1/6 and added
  ~9–12 s/screen. Worse than stage-1 elements + snap; not used as the
  main path.
- **Mock demo numbers are not model results.** The demo in `index.html`
  has a Real/Mock selector: Real runs `VisionPsy2Adapter` against your
  local llama-server (default `http://localhost:8080`) with live progress,
  elapsed timer, overlay box and verbatim evidence quote, and shows an
  explicit error — never a substituted mock detection — when the server
  is unreachable. Mock mode is watermarked "MOCK — sample only" and its
  numbers are deterministic sample behaviour, not model results. Real-mode
  end-to-end check through the demo UI: 6/6 sample screens correct
  (safe twins silent, four trap classes boxed). Latency experiment
  2026-12-24 (prompt cache disabled, warm-up excluded): capping the
  longest image side at 640px before stage 1 cut the demo median from
  39.2 s (1280px) to 15.6 s (range 14.0–23.1 s) with demo 6/6, dirty
  eval 18/18, FP 0/9 and box centre 9/9 preserved, so the demo now
  ships `maxImageDimension: 640`. A 512px cap was slightly faster
  (13.7 s) but not adopted — marginal gain against small-text OCR risk
  on real screens. Compact stage-1 prompt, 4 threads, ctx 2048/batch
  1024, and the official VisionPsy2-490M GGUF were all measured and
  rejected (no gain, slower, no gain, and 3/6 with heading-only
  transcripts respectively).

## Limitations (explicit)

- **Latency: not real-time, not watch mode.** Stage-1 transcription
  dominates. With the adopted 640px image cap: demo median 15.6 s/screen
  (14.0–23.1 s), dirty synthetic eval median 23.2 s/screen (safe screens
  pay the conditional second opinion, ~8–9 s when triggered), all on
  our 2-thread test VM. Historical uncapped figures: 39.2 s median demo
  at 1280px, 43.1 s realistic at 1280px, 46–58 s demo UI before the cap.
  Treat this as "check this screen before I click", not a live overlay.
- **Distant-paraphrase recall is unsolved.** When trap wording sits far
  from known verb/object families ("front the gas money", "talangi ongkos
  kirim", "eja kode enam angka"), fresh held-out risky recall swung
  1/8–8/8 across rounds, and both the current pipeline and model-first
  scored 1/12 on a deliberately distant-wording set. Widening the lexicon
  chases its tail: each fix repaired the previous set (regression) without
  guaranteeing the next. Real progress here likely needs a stronger
  classifier or fine-tuning, not another prompt/lexicon round.
- **Credential phishing is not covered.** Pure login-clone probes were
  classified `none` 3/3. That is a known product gap, not a correct
  result; the four classes above are the whole scope today.
- **Real risky screenshots: n=1 so far.** The public dataset we could use
  for internal evaluation contained exactly one content-bearing crypto
  trap (a seed-import screen); the rest of the realistic risky screens are
  third-party-style templates. Field claims wait for a richer real risky
  set. Third-party dataset images are not in this repo and are not
  redistributed.
- **Synthetic screens share one renderer family.** Crisp button/input
  rectangles and clean text flatter both transcription and snap. Gradient,
  borderless, or photo-of-screen UIs can make snap pick the wrong
  rectangle; pair pass on the realistic template pairs was 1/4 frozen,
  2/4 after fixes — below our own ≥70% brief target.
- **FP 0 is an observation, not a guarantee.** Zero false positives were
  observed on the synthetic eval safe set (0/9) and realistic safe set
  (0/15), but fresh held-out rounds produced FP incidents (2/8 and 1/8,
  each generic-fixed and re-verified on the demoted set), and the current
  pipeline false-positived 1/12 on the distant-wording fresh set (a legit
  self-entry SMS-OTP login screen). Safe-screen silence is the property we
  protect most; it is measured, not promised.

## Run it

No build step, no npm dependencies. The model runs locally via llama.cpp;
after the one-time download everything works offline with no API key.

1. Download the model (Apache 2.0):
   [huggingface.co/qvac/VisionPsy2-850M-GGUF](https://huggingface.co/qvac/VisionPsy2-850M-GGUF)
   — `VisionPsy2-850M-q4_k_m-imat.gguf` (464 MB) +
   `mmproj-VisionPsy2-850M-q8.gguf` (114 MB). Keep them outside the repo
   (`.gitignore` already excludes `models/` and `*.gguf`).
2. Start a local llama-server (llama.cpp) with the vision projector:

   ```bash
   llama-server -m models/VisionPsy2-850M-q4_k_m-imat.gguf \
     --mmproj models/mmproj-VisionPsy2-850M-q8.gguf \
     --jinja -c 4096 -t 2 -b 512 -ub 512 -np 1 \
     --host 127.0.0.1 --port 8080
   # -np 1: single slot; the default 4 slots fragmented the KV cache
   # and returned HTTP 500 mid-run in our latency test.
   ```

3. Demo UI (Real mode needs the llama-server from step 2; Mock mode is
   watermarked sample-only):

   ```bash
   python3 -m http.server 8000
   # then visit http://localhost:8000
   ```

4. Real pipeline: instantiate the adapter with the local endpoint
   (defaults: `stage2: 'rules'`, conditional second opinion on, snap on):

   ```js
   const { VisionPsy2Adapter } = require('./src/adapters.js');
   const adapter = new VisionPsy2Adapter({
     endpoint: 'http://127.0.0.1:8080/v1/chat/completions',
     maxImageDimension: 640 // adopted latency cap, see Limitations
   });
   const result = await adapter.analyzeImage(null, screenshotDataUrl);
   // result: { label, confidence, box, boxSource, evidence, transcript,
   //           elements, policy, secondOpinion, timings, ... }
   // with no endpoint configured it returns
   // { status: 'model_not_connected', ... } instead of inventing a
   // detection.
   ```

5. Tests (61 checks: core policy/eval + transcript policy, matcher, snap,
   salvage parser, second-opinion veto, model-first veto, demo wiring):

   ```bash
   node tests/core.test.js
   node tests/policy.test.js
   node tests/wiring.test.js
   ```

## Privacy

Everything runs locally. Screenshots are sent only to the llama-server on
your own machine (default `127.0.0.1`); there is no account, analytics, or
cloud inference. Checking a wallet screen should not require trusting a
server with it — that is the point of the project. Sample screens in the
demo are synthetic; no real wallet, brand assets, or user data are used.

## License

Code: MIT (see [LICENSE](LICENSE)), © 2026 Angklers.
Model: VisionPsy2-850M by QVAC/Tether AI Research, Apache 2.0, downloaded
separately from Hugging Face and not redistributed here. llama.cpp is a
separate project under its own license.

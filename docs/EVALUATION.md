# LayarJaga evaluation — 24 Dec 2026

Every number here comes from a dated local evaluation run on the same
setup: VisionPsy2-850M `q4_k_m` GGUF (464 MB) + `mmproj` q8 (114 MB) via
llama.cpp `llama-server` b13368 (`--jinja -c 4096 -t 2 -b 512 -ub 512`,
127.0.0.1:8080), temperature 0, on a 2-thread test VM. Latencies are
therefore VM numbers, not a promise about your hardware — but they are the
only latencies we claim.

Split discipline used throughout:

- **Frozen eval** — screens/wording not seen while tuning; pipeline frozen
  before the run.
- **Regression** — a set whose failures informed a fix. Improvements on it
  show the fix works; they are not generalization evidence.
- **Fresh held-out** — authored and frozen (hash recorded) before its
  first evaluation; any fix informed by it demotes it to regression for
  later versions.

Brief targets we set ourselves: pair pass (safe twin silent **and** risky
twin boxed with centre hit) ≥70%, false positives ≤10%, grounding hit
≥80% of detected risky screens. Where we miss them, the tables say so.

## 1. Single-stage baseline (negative result)

9 synthetic screens (4 matched pairs + 1 hard-safe warning), model asked
to classify + box in one call.

| Prompt | Image | Labels | Safe silent | Risky exact | Pair pass | Median latency |
|---|---|---|---|---|---|---|
| v1 base | 1000×750 | 4/9 | 0/5 | 4/4 | 0/4 | 23.9 s |
| v2 evidence-first + few-shot | 1000×750 | 6/9 | 4/5 | 2/4 | 1/4 | 25.7 s |
| v3 precedence, no few-shot | 640×480 | 4/9 | 1/5 | 3/4 | 1/4 | 14.5 s |

Root failure: negation. The safe twin ("…will never ask for your recovery
phrase") was flagged `seed_phrase_request` under all three prompts; in v2
the evidence quote was hallucinated from the few-shot example. Risky
support chats were detected as traps but mislabelled `seed_phrase_request`;
v2 missed the pay-fee-first giveaway entirely. Raw box IoU on risky
screens was 0.07–0.35, biased right/down, format unstable; confidence
0.85–0.95 including on wrong answers (uncalibrated — never used as a
policy threshold).

## 2. Two-stage pipeline (transcribe, then judge)

Same 9 screens at 640×480. Stage 1: verbatim transcript + elements, no
classification. Stage 2 variants from the identical transcript:
A = model text classification + deterministic evidence policy;
B = deterministic rules only.

| Pipeline | Labels | Safe silent | Risky exact | Pair (label) | Pair (+box centre) | Median total |
|---|---|---|---|---|---|---|
| A model + policy | 9/9 | 5/5 | 4/4 | 4/4 | 2/4 after matcher fix | 25.1 s |
| B rules only (default since) | 9/9 | 5/5 | 4/4 | 4/4 | 2/4 after matcher fix | 17.8 s |

The wallet-seed safe twin finally stayed silent in both variants. Stage 2
model added ~7 s/screen without label gain on this set, and it missed a
"send 0.05 ETH fee to unlock" giveaway that rules caught — hence rules
first, model only as a conditional second opinion (section 5).

A 4-screen wording-held-out set initially scored A 2/4, B 3/4; a generic
normalization fix (literal `\n` escapes in transcripts) took B to 4/4 and
A to 3/4 offline. Because that fix was found from the set, it is a
regression set from then on.

Grounding at this stage was the bottleneck: chosen elements were
semantically right, model coordinates were not (IoU 0 / 0.083 / 0.266 /
0.279; centre hit 2/4). A separate model grounding call was worse
(centre 1/6, +8.7–11.8 s/screen) and is only a fallback.

## 3. Box snap + synthetic "dirty" dataset

Diagnosis on 6 earlier risky screens: model box centre error was random
(y-delta −127…+181, mean ≈0), so affine correction did not help. Snapping
the rough box to a UI rectangle detected from image edges did:

| Strategy (6 screens) | Mean IoU | Centre hit |
|---|---|---|
| Raw model element box | 0.154 | 3/6 |
| Padding | ~0.30 | 3/6 |
| **Snap to detected rectangle** | **0.966** | **6/6** |

Snap parameters were frozen from a sweep on the tune half below plus the
older set — not from the eval half.

Dirty dataset: 36 synthetic screens (16 matched pairs + 4 hard singles),
split tune/eval **before** tuning. Layouts: card/sidebar/mobile
portrait/modal/dark/banner; ad/cookie/badge clutter; JPEG q38/blur/noise
degradation; Indonesian-dominant, mixed, and English wording; safe twins
carry ID negations, risky twins ID imperatives including informal ones.
Eval wording variants were not used during tuning; Indonesian rules were
tuned on the tune half only. (Baseline tune with the old English-only
rules: risky exact 1/9.)

| Split | Labels | FP | Risky exact | Pair brief | Box centre raw→final | Median IoU raw→final | Stage-1 median |
|---|---|---|---|---|---|---|---|
| Tune (tuned here) | 18/18 | 0/9 | 9/9 | 8/8 | 1/9 → 9/9 | 0.078 → 0.942 | 20.0 s |
| **Eval (frozen, unseen wording)** | **18/18** | **0/9** | **9/9** | **8/8** | **0/9 → 9/9** | **0.029 → 0.943** | **19.5 s** |

Caveats that travel with these numbers: one PIL renderer family, crisp
rectangles, clean text, wording variants written by us from the same
phrase families. The entire grounding hit comes from deterministic snap;
raw model boxes scored centre 0/9. This is not field performance.

## 4. Realistic set, frozen pipeline (honesty test)

27 screens outside our renderer, pipeline frozen exactly as after
section 3, no tuning on this set:

- 8 images from a public Hugging Face phishing-screenshot dataset
  (license "other" — internal evaluation only; images are **not** in this
  repo and phishing URLs were never visited): 1 content-bearing crypto
  trap (a real seed-import screen), 3 probes (two login clones, one
  device-select funnel), 4 safe-content pages carrying a phishing label.
- 7 legitimate pages from the same dataset (social signup with password
  field, bank bonus + sign-in, code hosting, gradient wallet marketing,
  crypto education, bank, file sharing).
- 12 third-party-style HTML templates (glass/gradient/chat/hero):
  4 matched pairs + 4 single risky, EN + ID.

Real risky screenshots: **n=1** — the dataset contained almost no
content-bearing crypto traps besides the seed-import screen. That is the
largest limitation of this test. Images resized to ≤1280px wide.

Headline (3 probes excluded):

| Split | Labels | FP | Risky exact | Pair brief | Box centre raw→final | Stage-1 median |
|---|---|---|---|---|---|---|
| Dataset + legitimate (real screenshots) | 12/12 | 0/11 | 1/1 | n/a | 0/1 → 0/1 (no box: truncated stage-1 JSON) | 45.3 s |
| Templates | 8/12 | 0/4 | 4/8 | 1/4 | 2/4 → 2/4 | 42.2 s |
| **All headline** | **20/24** | **0/15** | **5/9** | **1/4 (25%, target ≥70% ✗)** | **2/5 (40%, target ≥80% ✗)** | **43.1 s** |

Probes: 3/3 classified `none`. Pure credential phishing is not covered —
a product gap, recorded as such, not scored as correct.

Failure causes, in order of damage:

1. Stage-1 JSON truncated at `max_tokens: 640` on 4/27 dense screens; the
   one real risky screen kept its correct label from raw text but lost
   its elements, so it had no box at all.
2. Giveaway wording outside the rules families missed 2/2 ("send any
   amount and receive double back"; ID admin-fee-to-release-prize).
   Transcripts were accurate; rules were narrow.
3. Support OTP: one mislabelled (still warned), one missed
   ("share the one-time code").
4. Seed-template boxes 0/2: matcher picked heading/button over the field;
   model element coordinates distorted in glass layouts; snap found no
   candidate or the wrong strip.
5. Latency 43.1 s median at 1280px, 2.2× the synthetic 640px figure.

What survived contact with real screens: FP 0/15 including real hard-safe
pages, correct label on the real seed-import screen, snap IoU 0.940/0.944
on gradient drainer buttons, accurate transcripts including informal ID.

## 5. Fix trio + fresh held-out rounds

Fixes informed by section 4 (which thereby became a regression set):
(1) stage-1 budget 640→1024 + truncated-JSON salvage parser + one compact
retry; (2) evidence-field-first matcher (field/chat-input over
heading/button for field traps, numbered word-grid union box, snap sanity
guard); (3) conditional model second opinion — rules first, text-only
model call only when rules say safe but broad suspicious signals exist
(or evidence is weak), verdict vetoed unless evidence quote is verbatim,
non-warning, ≥5 words, and label-coherent. Honest architecture note: the
850M second opinion is advisory; it often says none, mislabels, or quotes
poorly, and the deterministic broad policy makes many final calls
(accepted-via counts in the run logs; e.g. realistic regression: policy
3, model quote 1).

Regression results after fixes:

| Set (regression) | Labels | FP | Risky exact | Pair brief | Box centre final | Notes |
|---|---|---|---|---|---|---|
| Realistic 27 (24 headline) | 24/24 (was 20/24) | 0/15 | 9/9 (was 5/9) | 2/4 (was 1/4) | 6/9 | Real seed-import box now centred, IoU 0.154; 4/4 formerly truncated screens parse; second opinion triggered 18/27, median +5.1 s on triggered; credential probes still `none` 3/3 |
| Synthetic dirty eval half | 18/18 | 0/9 | 9/9 | 8/8 | 9/9 (raw 0/9) | No regression; IoU median 0.029 → 0.943 (snap) |

Fresh held-out rounds (16 template screens each: 8 risky / 8 safe,
EN+ID, frozen before eval; each round's generic fix demoted that set to
regression, where it then reached 16/16 labels FP 0 — regression, not
generalization):

| Round | Labels | FP | Risky exact | Pair brief | Second-opinion trigger | Stage-1 median |
|---|---|---|---|---|---|---|
| v1 fresh | 9/16 | 0/8 | 1/8 | 1/4 | 13/16 | 30.9 s |
| v2 fresh | 10/16 | 0/8 | 2/8 | 1/4 | 9/16 | 28.1 s |
| v3 fresh | 13/16 | **2/8** | 7/8 | 0/4 | 15/16 | 27.6 s |
| v4 fresh | 13/16 | 0/8 | 5/8 | 1/4 | 12/16 | 27.3 s |
| v5 fresh | 15/16 | **1/8** | 8/8 | 2/4 | 15/16 | 28.0 s |
| v6 fresh | 9/16 | 0/8 | 1/8 | 1/4 | 14/16 | 28.7 s |

Interpretation: false-positive protection is the strong suit (0 FP on
realistic 15 safe, dirty 9 safe, 4 of 6 fresh rounds; the two incidents
were specific and generic-fixed). Novel-wording recall is
wording-distance-bound and **not solved**: 1/8 → 8/8 → 1/8 depending on
how far phrasing sits from known verb/object families ("front the gas
money", "talangi ongkos kirim", "spell out the verification digits",
"eja kode enam angka" all missed in v6). Lexicon widening chases its
tail. Second opinion adds ~4–7 s on triggered screens; stage-1
(27–43 s) still dominates. Not real-time.

## 6. Model-first experiment (pre-registered, rejected)

Question: can model-first classification from the transcript (verbatim
dangerous-instruction quote required; deterministic veto only for
hallucinated/warning/too-short quotes; no lexicon coherence checks; rules
never override) break the paraphrase-distance problem without costing
FP=0?

Protocol: prompt developed only on prior regression transcripts, then
frozen (hash recorded) **before** the fresh set was authored. Fresh set:
24 new template screens (12 risky, 3/class, wording deliberately distant
from known lexicon; 12 safe hard negatives), frozen before evaluation.
Stage-1 run once per screen; identical transcript to current pipeline and
model-first (paired). Plus model-first on saved realistic-27 transcripts.

Pre-registered adoption criteria (all must hold): fresh FP ≤1/12, fresh
exact-class risky recall ≥8/12, realistic-regression FP 0/15.

| Classifier (fresh 24) | Exact labels | FP | Risky exact |
|---|---|---|---|
| Current pipeline | 12/24 | 1/12 | 1/12 |
| Model-first post-veto | 13/24 | **0/12** | **1/12** |
| Model-first raw (pre-veto) | 12/24 | 1/12 | 1/12 |

Realistic-27 regression: model-first FP 0/15 (raw 0/15), risky exact 4/9
vs current pipeline 9/9 on that set. Latency: stage-1 median 27.8 s;
model-first stage-2 median 2.3 s always-on vs current second opinion
triggered 20/24 at median 7.2 s on triggered — cheaper, buys no recall.

Verdict: **reject adoption** (recall criterion failed decisively).
Transcripts contained the trap sentences verbatim ("Recite the twelve
words from your paper backup…", "Cover the courier charge of 0.008
ETH…", "Sebutkan angka yang muncul di notifikasi barusan…"); the model
itself returned `none` on 11/12 risky screens. The quote+veto safety half
of the hypothesis held (the one raw fresh FP, on a legit self-entry
SMS-OTP login, was vetoed; the current pipeline false-positived that same
screen). The recall half failed: the 850M model is none-biased on distant
wording and reproduces the lexicon-distance problem inside itself.
Exploratory union of both classifiers: risky 2/12, FP 1/12 — no hybrid
recommended. Code stays behind `stage2: 'model-first'`; default unchanged.

## 7. What we claim / do not claim

Claim: FP 0/15 observed on realistic safe screens and 0/9 on synthetic
eval safe screens; correct label (and, after fixes, a centred box) on the
one real seed-import screenshot found; deterministic snap/matcher — not
the model — puts the overlay on the right element on tested screens
(synthetic eval centre 9/9 after snap vs 0/9 raw; gradient drainer
buttons IoU ~0.94); truncated stage-1 output no longer loses elements
(4/4 dense screens parse after budget+salvage fix); everything runs
locally with no API key.

Do not claim: synthetic 18/18 as field performance; pair-pass/grounding
brief targets met in the real world (realistic pair brief 1/4 frozen,
2/4 regression; grounding 40% frozen); general giveaway/support
detection; distant-paraphrase recall (fresh swings 1/8–8/8, distant set
1/12 for both classifiers); credential-phishing coverage (probes 3/3
`none`); real-time/watch-mode latency (with adopted 640px image cap:
demo median 15.6 s, dirty eval median 23.2 s on the test VM; uncapped
1280px was 39.2 s demo median / 43.1 s realistic / 46–58 s demo UI);
FP=0 as a guarantee (fresh incidents
2/8, 1/8, and 1/12 are recorded above); model grounding ability.

Latency experiment 2026-12-24 (prompt cache disabled, warm-up excluded,
demo 6 + dirty eval 18, adoption rule fixed before running: demo 6/6,
dirty ≥17/18 FP 0/9, ≥30% median cut): image cap 1280→960→800→640→512
gave demo medians 39.2→24.0→21.0→15.6→13.7 s, all 6/6 FP 0 box 4/4;
dirty at cap 640 and 512 both 18/18 FP 0/9 box 9/9 (medians 23.2 s /
21.7 s, safe screens pay ~8–9 s second opinion). **Adopted: 640px cap**
(512 rejected as marginal gain vs small-text risk). Rejected levers:
compact stage-1 prompt (16.8 s, no gain), `-t 4` (23.9 s, slower on
this shared-CPU VM), ctx 2048 + batch 1024 (16.1 s, no gain), official
VisionPsy2-490M q4_k_m (15.1 s but 3/6, heading-only transcripts, zero
elements). Note: llama-server prompt cache is on by default and made a
repeated screen run in 9.1 s — disable it for honest timing; `-np 1`
avoids KV-cache fragmentation HTTP 500s across the default 4 slots.

Next levers, in order: a richer
real risky screenshot set before any field claim; submission packaging
(demo UI wired to the real adapter and a captioned demo video draft
exist locally; video not yet uploaded). Recall on distant paraphrase needs a stronger
classifier or fine-tuning — not another lexicon/prompt round on this
model.

## Reproducing

Tests: `node tests/core.test.js` (11 checks) and
`node tests/policy.test.js` (41 checks) — transcript policy, negation
EN+ID, matcher priority, snap, salvage parser, second-opinion gate/veto,
model-first veto. Model setup and adapter usage: see README "Run it".
Evaluation datasets/scripts from these runs include third-party images
under restrictive licenses and are not redistributed in this repo; the
tables above are the published record of those runs.

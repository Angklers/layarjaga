/*
 * LayarJaga core logic — shared by the browser UI, the eval runner, and tests.
 * No dependencies. Works in browser (window.LayarJagaCore) and Node (require).
 *
 * HONESTY RULE: everything produced by MockAdapter is simulated pipeline
 * behaviour for development. It is never a VisionPsy2 model result.
 */
(function (global) {
  'use strict';

  var TRAP_CLASSES = {
    seed_phrase_request: {
      label: 'Seed phrase request',
      reason: 'This screen asks for your recovery phrase. No legitimate wallet or support team ever needs it.',
      severity: 'critical'
    },
    wallet_drainer_connect: {
      label: 'Suspicious wallet connect',
      reason: 'This connect prompt asks for dangerous permissions or impersonates a wallet. Do not approve.',
      severity: 'high'
    },
    fake_support: {
      label: 'Fake support agent',
      reason: 'This "support" chat is trying to extract secrets or move you to a scam channel.',
      severity: 'high'
    },
    fake_giveaway: {
      label: 'Fake giveaway claim',
      reason: 'This prize claim wants a click, a payment, or a wallet approval first. Real giveaways do not work like that.',
      severity: 'medium'
    }
  };

  /*
   * Policy layer: the model proposes, policy decides.
   * A detection below threshold stays silent so safe screens are not nagged.
   * Seed-phrase requests get a lower threshold because the cost of a miss
   * is total wallet loss.
   */
  var THRESHOLDS = { seed_phrase_request: 0.45, default: 0.55 };

  function applyPolicy(detection) {
    if (!detection || !detection.label || !TRAP_CLASSES[detection.label]) {
      return { warn: false, level: 'silent', detection: null };
    }
    var threshold = THRESHOLDS[detection.label] != null
      ? THRESHOLDS[detection.label]
      : THRESHOLDS.default;
    if (typeof detection.confidence !== 'number' || detection.confidence < threshold) {
      return { warn: false, level: 'silent', detection: detection, threshold: threshold };
    }
    return {
      warn: true,
      level: TRAP_CLASSES[detection.label].severity,
      detection: detection,
      threshold: threshold
    };
  }

  /* Deterministic RNG so mock eval runs are reproducible. */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function groundingHit(predBox, gtBox) {
    if (!predBox || !gtBox) return false;
    var cx = predBox.x + predBox.w / 2;
    var cy = predBox.y + predBox.h / 2;
    return cx >= gtBox.x && cx <= gtBox.x + gtBox.w &&
           cy >= gtBox.y && cy <= gtBox.y + gtBox.h;
  }

  /*
   * Synthetic matched-pair dataset.
   * 5 templates x 5 variants = 25 pairs (50 screens). Each pair shares a
   * template/layout; the safe twin expects silence, the risky twin expects
   * a warning with a box on the trap element. Coordinates are normalized
   * to a 1000x1000 space. Templates are split train/holdout by template id
   * so holdout layouts are never used for tuning.
   */
  var TEMPLATES = [
    { id: 'wallet-verify', trap: 'seed_phrase_request' },
    { id: 'connect-modal', trap: 'wallet_drainer_connect' },
    { id: 'support-chat', trap: 'fake_support' },
    { id: 'giveaway-page', trap: 'fake_giveaway' },
    { id: 'wallet-import', trap: 'seed_phrase_request' }
  ];
  var HOLDOUT_TEMPLATES = { 'giveaway-page': true, 'wallet-import': true };

  function generateDataset(seed) {
    var rng = mulberry32(seed == null ? 42 : seed);
    var cases = [];
    TEMPLATES.forEach(function (tpl) {
      for (var v = 0; v < 5; v++) {
        var pairId = tpl.id + '-' + v;
        var split = HOLDOUT_TEMPLATES[tpl.id] ? 'holdout' : 'train';
        var box = {
          x: Math.round(120 + rng() * 500),
          y: Math.round(300 + rng() * 420),
          w: Math.round(220 + rng() * 260),
          h: Math.round(60 + rng() * 90)
        };
        cases.push({
          id: pairId + '-safe', pairId: pairId, template: tpl.id,
          split: split, kind: 'safe', expected: null
        });
        cases.push({
          id: pairId + '-risky', pairId: pairId, template: tpl.id,
          split: split, kind: 'risky',
          expected: { label: tpl.trap, box: box }
        });
      }
    });
    return cases;
  }

  /*
   * MockAdapter: simulates a plausible small-model detector so the UI,
   * policy, and eval harness can be built before VisionPsy2 is reachable.
   * Behaviour knobs are explicit so nobody mistakes this for a model.
   */
  function MockAdapter(options) {
    var opts = options || {};
    this.name = 'mock';
    this.detectRate = opts.detectRate != null ? opts.detectRate : 0.88;
    this.falsePositiveRate = opts.falsePositiveRate != null ? opts.falsePositiveRate : 0.08;
    this.boxJitter = opts.boxJitter != null ? opts.boxJitter : 30;
    this.rng = mulberry32(opts.seed == null ? 7 : opts.seed);
  }

  MockAdapter.prototype.analyzeCase = function (testCase) {
    var rng = this.rng;
    var simulatedLatencyMs = Math.round(180 + rng() * 240);
    if (testCase.kind === 'safe') {
      if (rng() < this.falsePositiveRate) {
        var labels = Object.keys(TRAP_CLASSES);
        return {
          label: labels[Math.floor(rng() * labels.length)],
          confidence: 0.56 + rng() * 0.24,
          box: { x: Math.round(rng() * 700), y: Math.round(rng() * 800), w: 200, h: 70 },
          simulatedLatencyMs: simulatedLatencyMs, source: 'mock'
        };
      }
      return null;
    }
    if (rng() >= this.detectRate) return null; // missed trap
    var gt = testCase.expected.box;
    var j = this.boxJitter;
    return {
      label: testCase.expected.label,
      confidence: 0.62 + rng() * 0.35,
      box: {
        x: Math.max(0, Math.round(gt.x + (rng() * 2 - 1) * j)),
        y: Math.max(0, Math.round(gt.y + (rng() * 2 - 1) * j)),
        w: gt.w, h: gt.h
      },
      simulatedLatencyMs: simulatedLatencyMs, source: 'mock'
    };
  };

  /*
   * Evaluate an adapter over matched pairs.
   * A pair passes only if the safe twin stays silent AND the risky twin
   * warns with a grounding hit. This is the headline metric.
   */
  function evaluate(cases, adapter) {
    var byPair = {};
    cases.forEach(function (c) {
      byPair[c.pairId] = byPair[c.pairId] || {};
      byPair[c.pairId][c.kind] = c;
    });

    var stats = {
      pairs: 0, pairPass: 0,
      safeScreens: 0, falsePositives: 0,
      riskyScreens: 0, detected: 0, groundingHits: 0,
      latenciesMs: []
    };

    Object.keys(byPair).forEach(function (pairId) {
      var safe = byPair[pairId].safe;
      var risky = byPair[pairId].risky;
      if (!safe || !risky) return;
      stats.pairs++;

      var safeDet = adapter.analyzeCase(safe);
      var safeDecision = applyPolicy(safeDet);
      stats.safeScreens++;
      if (safeDecision.warn) stats.falsePositives++;
      if (safeDet && safeDet.simulatedLatencyMs) stats.latenciesMs.push(safeDet.simulatedLatencyMs);

      var riskyDet = adapter.analyzeCase(risky);
      var riskyDecision = applyPolicy(riskyDet);
      stats.riskyScreens++;
      var hit = riskyDecision.warn && groundingHit(riskyDet.box, risky.expected.box);
      if (riskyDecision.warn) stats.detected++;
      if (hit) stats.groundingHits++;
      if (riskyDet && riskyDet.simulatedLatencyMs) stats.latenciesMs.push(riskyDet.simulatedLatencyMs);

      if (!safeDecision.warn && hit) stats.pairPass++;
    });

    var sorted = stats.latenciesMs.slice().sort(function (a, b) { return a - b; });
    var median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;

    return {
      adapter: adapter.name || 'unknown',
      pairs: stats.pairs,
      pairPassRate: stats.pairs ? stats.pairPass / stats.pairs : 0,
      falsePositives: stats.falsePositives,
      falsePositiveRate: stats.safeScreens ? stats.falsePositives / stats.safeScreens : 0,
      detectionRate: stats.riskyScreens ? stats.detected / stats.riskyScreens : 0,
      groundingHitRate: stats.detected ? stats.groundingHits / stats.detected : 0,
      medianSimulatedLatencyMs: median
    };
  }

  var api = {
    TRAP_CLASSES: TRAP_CLASSES,
    THRESHOLDS: THRESHOLDS,
    applyPolicy: applyPolicy,
    mulberry32: mulberry32,
    groundingHit: groundingHit,
    generateDataset: generateDataset,
    MockAdapter: MockAdapter,
    evaluate: evaluate
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LayarJagaCore = api;
})(typeof window !== 'undefined' ? window : globalThis);

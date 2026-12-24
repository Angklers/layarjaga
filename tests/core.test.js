'use strict';
/* Run: node tests/core.test.js */
const assert = require('node:assert');
const core = require('../src/core.js');
const adapters = require('../src/adapters.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

check('policy stays silent with no detection', () => {
  assert.strictEqual(core.applyPolicy(null).warn, false);
});

check('policy suppresses low-confidence detections', () => {
  const d = { label: 'fake_giveaway', confidence: 0.4, box: { x: 0, y: 0, w: 10, h: 10 } };
  assert.strictEqual(core.applyPolicy(d).warn, false);
});

check('seed-phrase requests warn at a lower threshold', () => {
  const d = { label: 'seed_phrase_request', confidence: 0.5, box: { x: 0, y: 0, w: 10, h: 10 } };
  const decision = core.applyPolicy(d);
  assert.strictEqual(decision.warn, true);
  assert.strictEqual(decision.level, 'critical');
});

check('unknown labels never warn', () => {
  const d = { label: 'not_a_trap', confidence: 0.99, box: { x: 0, y: 0, w: 10, h: 10 } };
  assert.strictEqual(core.applyPolicy(d).warn, false);
});

check('grounding hit uses predicted box centre', () => {
  const gt = { x: 100, y: 100, w: 200, h: 100 };
  assert.strictEqual(core.groundingHit({ x: 150, y: 120, w: 100, h: 60 }, gt), true);
  assert.strictEqual(core.groundingHit({ x: 500, y: 500, w: 100, h: 60 }, gt), false);
  assert.strictEqual(core.groundingHit(null, gt), false);
});

check('dataset is 25 matched pairs with holdout templates', () => {
  const cases = core.generateDataset(42);
  assert.strictEqual(cases.length, 50);
  assert.strictEqual(cases.filter(c => c.kind === 'safe').length, 25);
  assert.strictEqual(cases.filter(c => c.kind === 'risky').length, 25);
  assert.ok(cases.some(c => c.split === 'holdout'));
  assert.ok(cases.every(c => c.kind === 'safe' ? c.expected === null : c.expected.box));
});

check('dataset generation is deterministic', () => {
  assert.deepStrictEqual(core.generateDataset(42), core.generateDataset(42));
});

check('mock evaluation produces sane, reproducible metrics', () => {
  const run = () => core.evaluate(core.generateDataset(42), new core.MockAdapter({ seed: 7 }));
  const a = run(), b = run();
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.pairs, 25);
  assert.ok(a.pairPassRate > 0.5 && a.pairPassRate <= 1, 'pair pass rate in range');
  assert.ok(a.falsePositiveRate <= 0.3, 'false positive rate bounded');
  assert.ok(a.groundingHitRate > 0.8, 'jittered boxes mostly hit');
  console.log('   mock metrics:', JSON.stringify(a));
});

check('perfect adapter passes every pair; blind adapter passes none', () => {
  const cases = core.generateDataset(1);
  const perfect = {
    name: 'perfect',
    analyzeCase(c) {
      return c.kind === 'safe' ? null
        : { label: c.expected.label, confidence: 0.99, box: c.expected.box };
    }
  };
  const blind = { name: 'blind', analyzeCase() { return null; } };
  assert.strictEqual(core.evaluate(cases, perfect).pairPassRate, 1);
  assert.strictEqual(core.evaluate(cases, blind).pairPassRate, 0);
});

check('UI mock adapter is deterministic on samples and honest on images', async () => {
  const mock = new adapters.MockAdapter();
  assert.strictEqual(mock.analyzeSample({ kind: 'safe' }), null);
  const det = mock.analyzeSample({
    kind: 'risky', trapLabel: 'seed_phrase_request', mockConfidence: 0.96,
    targetBoxPct: { x: 6, y: 44, w: 88, h: 15 }
  });
  assert.strictEqual(det.label, 'seed_phrase_request');
  const img = await mock.analyzeImage(null);
  assert.strictEqual(img.status, 'model_not_connected');
});

check('VisionPsy2 adapter without endpoint reports not connected', async () => {
  const v = new adapters.VisionPsy2Adapter();
  const r = await v.analyzeImage(null);
  assert.strictEqual(r.status, 'model_not_connected');
});

(async () => {
  // async checks above register synchronously; give them a tick to finish
  await new Promise(r => setTimeout(r, 50));
  console.log(`\n${passed} checks passed`);
})().catch(err => { console.error(err); process.exit(1); });

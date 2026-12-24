'use strict';
/*
 * Run: node eval/run-eval.js [--seed 42]
 * Prints a markdown metrics table. MOCK numbers validate the policy and
 * harness only — submission tables must come from VisionPsy2 runs.
 */
const core = require('../src/core.js');

const seedArg = process.argv.indexOf('--seed');
const seed = seedArg >= 0 ? Number(process.argv[seedArg + 1]) : 42;

const cases = core.generateDataset(seed);
const r = core.evaluate(cases, new core.MockAdapter({ seed: 7 }));
const pct = x => (x * 100).toFixed(1) + '%';

console.log('## LayarJaga evaluation (MOCK adapter — not model results)\n');
console.log('| Metric | Result |');
console.log('|---|---:|');
console.log(`| Matched pairs | ${r.pairs} |`);
console.log(`| **Pair pass rate** | **${pct(r.pairPassRate)}** |`);
console.log(`| False positives on safe twins | ${r.falsePositives} (${pct(r.falsePositiveRate)}) |`);
console.log(`| Risky twins detected | ${pct(r.detectionRate)} |`);
console.log(`| Grounding hit rate (of detected) | ${pct(r.groundingHitRate)} |`);
console.log(`| Median simulated latency | ${r.medianSimulatedLatencyMs} ms |`);
console.log('\nSimulated detector: detect 88%, false-positive 8%, box jitter ±30/1000, seed ' + seed + '.');

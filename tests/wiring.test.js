'use strict';
/* Run: node tests/wiring.test.js
 * Demo wiring smoke checks: adapter progress phases for the UI and
 * static honesty guarantees in index.html (real default probe, mock
 * watermark, explicit error instead of silent mock fallback). */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const a = require('../src/adapters.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }

function fakeFetch(replies) {
  let calls = 0;
  return async () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: replies[Math.min(calls++, replies.length - 1)] } }] }) });
}

async function main() {
  /* Risky screen: transcribing -> classifying -> boxing -> done */
  const phases = [];
  const risky = new a.VisionPsy2Adapter({
    endpoint: 'http://local.test/v1/chat/completions', snap: false,
    onProgress: (p) => phases.push(p),
    fetchImpl: fakeFetch([JSON.stringify({
      transcript: 'Verify your wallet\nEnter your 12-word recovery phrase...',
      elements: [{ text: 'Enter your 12-word recovery phrase...', box: [60, 440, 940, 590] }]
    })])
  });
  const r1 = await risky.analyzeImage(null, 'data:image/png;base64,AAAA');
  check('wiring: risky run emits transcribing/classifying/boxing/done', () => {
    assert.strictEqual(r1.label, 'seed_phrase_request');
    assert.deepStrictEqual(phases, ['transcribing', 'classifying', 'boxing', 'done']);
    assert.ok(r1.box, 'box expected');
    assert.ok(r1.evidence, 'verbatim evidence expected for UI banner');
  });

  /* Safe screen: never pays for boxing */
  const phases2 = [];
  const safe = new a.VisionPsy2Adapter({
    endpoint: 'http://local.test/v1/chat/completions', snap: false,
    onProgress: (p) => phases2.push(p),
    fetchImpl: fakeFetch([JSON.stringify({
      transcript: 'Choose an account\nNovaWallet will never ask for your recovery phrase.',
      elements: [{ text: 'Account 1', box: [60, 440, 940, 590] }]
    })])
  });
  const r2 = await safe.analyzeImage(null, 'data:image/png;base64,AAAA');
  check('wiring: safe run skips boxing phase and stays silent', () => {
    assert.strictEqual(r2.label, 'none');
    assert.deepStrictEqual(phases2, ['transcribing', 'classifying', 'done']);
  });

  /* A throwing UI progress hook must not break analysis */
  const robust = new a.VisionPsy2Adapter({
    endpoint: 'http://local.test/v1/chat/completions', snap: false,
    onProgress: () => { throw new Error('ui bug'); },
    fetchImpl: fakeFetch([JSON.stringify({
      transcript: 'Portfolio\nBalance up today',
      elements: [{ text: 'Home', box: [10, 10, 200, 60] }]
    })])
  });
  const r3 = await robust.analyzeImage(null, 'data:image/png;base64,AAAA');
  check('wiring: throwing onProgress hook does not break analysis', () => {
    assert.strictEqual(r3.label, 'none');
  });

  /* Browser fetch must be bound: window.fetch throws "Illegal
   * invocation" when called with the adapter as `this`. Simulate a
   * strict-this global fetch (Node's own fetch tolerates unbound). */
  const realFetch = global.fetch;
  global.fetch = function () {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    return Promise.resolve({ ok: true, json: async () => ({
      choices: [{ message: { content: JSON.stringify({
        transcript: 'Portfolio\nBalance up today',
        elements: [{ text: 'Home', box: [10, 10, 200, 60] }] }) } }] }) });
  };
  try {
    const bound = new a.VisionPsy2Adapter({
      endpoint: 'http://local.test/v1/chat/completions', snap: false });
    const r4 = await bound.analyzeImage(null, 'data:image/png;base64,AAAA');
    check('wiring: default fetch is bound (browser Illegal invocation regression)', () => {
      assert.strictEqual(r4.label, 'none');
    });
  } finally {
    global.fetch = realFetch;
  }

  /* Static honesty guarantees in the demo page */
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  check('wiring: index.html has real/mock selector + localhost endpoint default', () => {
    assert.ok(html.includes('id="adapterReal"'), 'real selector missing');
    assert.ok(html.includes('id="adapterMock"'), 'mock selector missing');
    assert.ok(html.includes('value="http://localhost:8080"'), 'endpoint default missing');
    assert.ok(html.includes('VisionPsy2Adapter'), 'real adapter not wired');
  });
  check('wiring: mock is watermarked and real failure never falls back silently', () => {
    assert.ok(html.includes('MOCK — sample only'), 'mock watermark missing');
    assert.ok(html.includes('never substitutes mock detection'),
      'explicit no-silent-fallback error copy missing');
    assert.ok(html.includes('Real analysis failed'), 'explicit real error state missing');
  });
  check('wiring: progress phases + elapsed timer + evidence quote in UI', () => {
    assert.ok(html.includes('Transcribing screen with local VisionPsy2'));
    assert.ok(html.includes('progressTimer'));
    assert.ok(html.includes('Evidence the policy verified verbatim'));
  });

  /* Latency options: scaledSize cap + compact stage-1 prompt first */
  check('wiring: scaledSize caps longest side, preserves aspect, never upscales', () => {
    assert.deepStrictEqual(a.scaledSize(1280, 800, 640), { width: 640, height: 400 });
    assert.deepStrictEqual(a.scaledSize(432, 768, 640), { width: 360, height: 640 });
    assert.deepStrictEqual(a.scaledSize(640, 480, 800), { width: 640, height: 480 });
    assert.deepStrictEqual(a.scaledSize(1280, 800, 0), { width: 1280, height: 800 });
  });
  const prompts = [];
  const compact = new a.VisionPsy2Adapter({
    endpoint: 'http://local.test/v1/chat/completions', snap: false,
    compactStage1: true, maxImageDimension: 640,
    fetchImpl: async (url, opts) => {
      prompts.push(JSON.parse(opts.body).messages[0].content[1].text);
      return { ok: true, json: async () => ({ choices: [{ message: { content:
        JSON.stringify({ transcript: 'Portfolio\nBalance up today',
          elements: [{ text: 'Home', box: [10, 10, 200, 60] }] }) } }] }) };
    }
  });
  await compact.analyzeImage(null, 'data:image/png;base64,AAAA');
  check('wiring: compactStage1 sends compact prompt first, options stored', () => {
    assert.strictEqual(prompts[0], a.STAGE1_COMPACT_PROMPT);
    assert.strictEqual(compact.maxImageDimension, 640);
    assert.strictEqual(new a.VisionPsy2Adapter({}).maxImageDimension, 0);
    assert.strictEqual(new a.VisionPsy2Adapter({}).compactStage1, false);
  });

  console.log('\n' + passed + ' checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });

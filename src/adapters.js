/*
 * Model adapters — the ONLY place that knows how detection happens.
 * Swap MockAdapter for VisionPsy2Adapter via config; UI, policy, and eval
 * code do not change.
 *
 * Interface:
 *   analyzeSample(sample) -> detection | null      (built-in demo screens)
 *   analyzeImage(blob)    -> Promise<detection | {status:'model_not_connected', message}>
 * detection = { label, confidence, box:{x,y,w,h} in % of stage, source }
 */
(function (global) {
  'use strict';

  /*
   * Mock: deterministic on built-in sample screens so the demo flow,
   * overlay, and policy can be exercised end to end. It cannot read
   * arbitrary screenshots and says so instead of faking a result.
   */
  function MockAdapter() { this.name = 'mock'; }

  MockAdapter.prototype.analyzeSample = function (sample) {
    if (!sample || sample.kind === 'safe') return null;
    return {
      label: sample.trapLabel,
      confidence: sample.mockConfidence || 0.91,
      box: sample.targetBoxPct,
      source: 'mock'
    };
  };

  MockAdapter.prototype.analyzeImage = function () {
    return Promise.resolve({
      status: 'model_not_connected',
      message: 'Mock adapter cannot read arbitrary screenshots yet. ' +
        'This is the exact seam where VisionPsy2 plugs in — no result is faked here.'
    });
  };

  /*
   * VisionPsy2 (QVAC, 850M, local). Official model/example links returned
   * 404 when checked 2026-12-24, so this adapter is a ready socket:
   * point `endpoint` at a local llama.cpp / Transformers sidecar that
   * accepts an image and returns {label, confidence, box} JSON, or fill
   * in runLocalInference() with the SDK once it is publicly reachable.
   * Nothing is sent to any cloud endpoint by design.
   */
  function VisionPsy2Adapter(config) {
    this.name = 'visionpsy2';
    this.endpoint = (config && config.endpoint) || null; // e.g. http://127.0.0.1:8080/analyze
  }

  VisionPsy2Adapter.prototype.analyzeSample = function () {
    throw new Error('VisionPsy2Adapter works on rendered pixels; use analyzeImage with a captured frame.');
  };

  VisionPsy2Adapter.prototype.analyzeImage = function (blob) {
    if (!this.endpoint) {
      return Promise.resolve({
        status: 'model_not_connected',
        message: 'VisionPsy2 local endpoint not configured yet (official links were 404 on 2026-12-24).'
      });
    }
    var form = new FormData();
    form.append('image', blob);
    return fetch(this.endpoint, { method: 'POST', body: form })
      .then(function (r) {
        if (!r.ok) throw new Error('Local model endpoint returned HTTP ' + r.status);
        return r.json();
      })
      .then(function (d) {
        return { label: d.label, confidence: d.confidence, box: d.box, source: 'visionpsy2' };
      });
  };

  var api = { MockAdapter: MockAdapter, VisionPsy2Adapter: VisionPsy2Adapter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LayarJagaAdapters = api;
})(typeof window !== 'undefined' ? window : globalThis);

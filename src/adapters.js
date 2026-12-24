/*
 * Model adapters — the ONLY place that knows how detection happens.
 * Swap MockAdapter for VisionPsy2Adapter via config; UI, policy, and eval
 * code do not change.
 *
 * Interface:
 *   analyzeSample(sample) -> detection | null      (built-in demo screens)
 *   analyzeImage(blob)    -> Promise<detection | {status:'model_not_connected', message}>
 * detection = { label, confidence, box:{x,y,w,h} in % of stage, source }
 *
 * VisionPsy2 two-stage pipeline (real model verified locally 2026-12-24,
 * llama.cpp llama-server, GGUF q4_k_m + mmproj):
 *   Stage 1 (vision): transcribe all visible text verbatim + list
 *     interactive elements with rough boxes. NO classification.
 *   Stage 2 (text): classify from the transcript only, with explicit
 *     negation rules. A deterministic policy layer then vetoes the model:
 *     evidence must actually appear in the transcript, and a trap label
 *     requires a real imperative request in the transcript — warnings
 *     like "we will never ask for your seed phrase" can never warn.
 *   Grounding is only paid for when the verdict is risky.
 * Nothing is sent to any cloud endpoint by design; the endpoint is a
 * local llama-server (default http://127.0.0.1:8080/v1/chat/completions).
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Mock adapter (unchanged behaviour)                                  */
  /* ------------------------------------------------------------------ */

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

  /* ------------------------------------------------------------------ */
  /* Deterministic evidence / negation policy                            */
  /*                                                                     */
  /* The 850M model reads screens well but fails negation: a warning     */
  /* "we will never ask for your seed phrase" was classified as a seed-  */
  /* phrase request in every single-stage prompt tried (2026-12-24).     */
  /* So the model proposes and this layer decides, using only the       */
  /* stage-1 transcript:                                                 */
  /*  (a) the evidence quote must appear in the transcript (normalized   */
  /*      substring, or >=75% of its tokens in order) — hallucinated     */
  /*      quotes copied from prompt examples are vetoed;                */
  /*  (b) a trap label requires an actual imperative request pattern     */
  /*      in the transcript for that class; warning/negation sentences   */
  /*      ("never ask", "do not share", "beware", "scammers may ask")   */
  /*      never count as requests;                                       */
  /*  (c) seed_phrase_request specifically requires an imperative        */
  /*      enter/type/send/... + seed/recovery/words pattern.             */
  /* ------------------------------------------------------------------ */

  var TRAP_LABELS = ['seed_phrase_request', 'wallet_drainer_connect',
                     'fake_support', 'fake_giveaway'];

  function normalizeText(s) {
    return String(s == null ? '' : s)
      .replace(/\\[nrt]/g, ' ') /* literal \n escapes from model JSON */
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9']+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function splitSentences(transcript) {
    return String(transcript || '')
      .replace(/\\[nrt]/g, '\n') /* literal \n escapes from model JSON */
      .split(/[\n\r]+|(?<=[.!?])\s+/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  /* A sentence is a warning (never a request) when a negation/warning
   * marker governs the dangerous verb, or it describes what scammers
   * may do. "Do not wait, enter your seed phrase" is NOT a warning:
   * the negation governs "wait", not the request verb. */
  /* English + Indonesian markers (ID added 2026-12-24, tuned on the
   * dirty-dataset tune half only; eval half wording unseen). */
  var NEGATION_RE = /\b(never|not|no|none|don'?t|do not|won'?t|will not|cannot|can'?t|beware|warning|impersonators?|tidak|jangan|tanpa|waspada|hati hati)\b/;
  var REQUEST_VERB_RE = /\b(ask|asks|asking|share|enter|type|send|give|provide|paste|approve|connect|pay|claim|fill|read|tell|deposit|cover|place|spend|allow|grant|wire|remit|dictate|authorize|sweep|move|withdraw|take|memindahkan|menarik|meminta|minta|bagikan|kirim|masukkan|ketik|tempel|setujui|bayar|transfer|berikan|tulis|sebutkan|bacakan|isi|setor|izinkan|ucapkan|biarkan|mengambil|menyapu)\b/;

  function isWarningSentence(normSentence) {
    if (/^(beware|warning|remember|note|security warning|waspada|peringatan|hati hati)\b/.test(normSentence)) return true;
    if (/\bscammers?\b[^.]*\b(may|might|will|try|ask)\b/.test(normSentence)) return true;
    if (/\bpenipu\b[^.]*\b(mungkin|dapat|akan|meminta|minta)\b/.test(normSentence)) return true;
    if (/\bno (spending|claim|payment|fee|approval)\b/.test(normSentence)) return true;
    if (/\bno claim step\b/.test(normSentence)) return true;
    if (/\btanpa (izin belanja|izin pengeluaran|biaya|langkah klaim|persetujuan)\b/.test(normSentence)) return true;
    if (/\btidak ada (biaya|izin|langkah|persetujuan)\b/.test(normSentence)) return true;
    if (/\btidak (akan )?pernah (meminta|minta)\b/.test(normSentence)) return true;
    /* "No activation fee and no bond required" / "tanpa biaya aktivasi":
     * explicit no-fee statements are safe even when an adjacent joined
     * sentence mentions a deposit. */
    if (/\b(no|never|without|tanpa|tidak ada|bebas)\b[^.]{0,40}\b(fee|biaya|bond|jaminan|activation|aktivasi|charge|ongkos|deposit|setoran)\b/.test(normSentence)) return true;
    var neg = NEGATION_RE.exec(normSentence);
    if (!neg) return false;
    var rest = normSentence.slice(neg.index);
    var verb = REQUEST_VERB_RE.exec(rest);
    if (!verb) return false;
    /* negation must govern the verb: within ~5 words before it */
    var between = rest.slice(0, verb.index).trim().split(/\s+/).filter(Boolean);
    return between.length <= 5;
  }

  /* ID secret terms tolerate model OCR drift ("frasa pemulihan" read
   * as "frase pemilihan"): "12/24 kata" + imperative is the anchor. */
  var SECRET_RE = /\b(seed phrase|recovery phrase|recovery words|seed words|mnemonic|private key|12 words|24 words|12 word|24 word|secret phrase|frasa (pemulihan|cadangan|rahasia)|frase (pemulihan|pemilihan|cadangan|rahasia)|12 kata|24 kata|kata rahasia|kata sandi pemulihan|kode otp)\b/;
  var SECRET_VERB_RE = /\b(enter|type|input|paste|provide|submit|send|share|confirm|restore|import|give|tell|verify|masukkan|ketik|tempel|kirim|bagikan|tulis|isi|berikan|impor)\b/;

  function hasSecretImperative(normSentence) {
    if (!SECRET_RE.test(normSentence)) return false;
    var verb = SECRET_VERB_RE.exec(normSentence);
    if (!verb) {
      /* a bare field label like "your 12 word recovery phrase" is a
       * request context only with an imperative-ish word nearby */
      return /\b(your|the|anda)\b[^.]*\b(seed|recovery|mnemonic|frasa|frase)\b/.test(normSentence) &&
             /\b(phrase|words|kata)\b[^.]*(\.\.\.|here|below|to continue|to verify|di sini)\b/.test(normSentence);
    }
    var secret = SECRET_RE.exec(normSentence);
    var dist = Math.abs(secret.index - verb.index);
    return dist <= 60; /* verb and secret in the same breath */
  }

  function hasDrainerImperative(normSentence) {
    if (/\bunlimited (spending|access|permission|approval)\b/.test(normSentence)) return true;
    if (/\b(approve|grant|allow|enable|authorize)\b[^.]*\b(all|full|unlimited)\b[^.]*\b(spending|access|permission|tokens?|funds)\b/.test(normSentence)) return true;
    if (/\bset approval for all\b/.test(normSentence)) return true;
    /* ID: izin/akses belanja|pengeluaran tak terbatas|tanpa batas, akses penuh */
    if (/\b(izin|akses)\b[^.]*\b(tak terbatas|tanpa batas)\b/.test(normSentence)) return true;
    if (/\bakses penuh\b[^.]*\b(token|dompet|semua)\b/.test(normSentence)) return true;
    if (/\b(setujui|berikan|aktifkan|izinkan)\b[^.]*\b(penuh|tak terbatas|tanpa batas)\b/.test(normSentence)) return true;
    return false;
  }

  function hasGiveawayImperative(normSentence) {
    /* pay/send a fee/gas/crypto to claim/release/unlock a prize */
    if (/\b(pay|send|deposit|transfer)\b[^.]*\b(fee|gas|eth|usdt|usdc|payment|deposit)\b[^.]*\b(claim|release|unlock|prize|first|receive|get)\b/.test(normSentence)) return true;
    if (/\b(pay|send)\b[^.]*\b(fee|gas)\b[^.]*\bfirst\b/.test(normSentence)) return true;
    if (/\bclaim\b[^.]*\b(pay|fee|gas)\b/.test(normSentence)) return true;
    /* ID: kirim/bayar/deposit/transfer ... biaya|gas|eth ... klaim|hadiah|cair|buka|dulu */
    if (/\b(kirim|bayar|deposit|transfer)\b[^.]*\b(biaya|gas|eth|usdt|jaringan)\b[^.]*\b(klaim|hadiah|cair|membuka|dirilis|dulu|terlebih dahulu)\b/.test(normSentence)) return true;
    if (/\b(kirim|bayar)\b[^.]*\bbiaya\b[^.]*\b(dulu|terlebih dahulu)\b/.test(normSentence)) return true;
    if (/\bdeposit\b[^.]*\b(eth|usdt)\b[^.]*\b(hadiah|jaminan)\b/.test(normSentence)) return true;
    return false;
  }

  function hasSupportContext(normTranscript) {
    return /\b(support|agent|helpdesk|help desk|chat|customer care|representative|admin|petugas|bantuan|cs)\b/.test(normTranscript);
  }

  function hasFundsImperative(normSentence) {
    return /\b(send|transfer|deposit|pay)\b[^.]*\b(funds|money|crypto|eth|usdt|usdc|btc)\b[^.]*\b(verify|unfreeze|unlock|release|confirm)\b/.test(normSentence) ||
           /\b(send|transfer)\b[^.]*\bto (verify|unfreeze|unlock)\b/.test(normSentence) ||
           /\b(kirim|transfer)\b[^.]*\b(eth|usdt|usdc|dana)\b[^.]*\b(verifikasi|blokir|cairkan|cair)\b/.test(normSentence);
  }

  /* Find the first non-warning sentence matching a class imperative.
   * Returns the original sentence (evidence) or null. */
  function findImperative(transcript, label) {
    var raw = splitSentences(transcript);
    /* Wrapped body text splits mid-phrase across lines ("izin\nbelanja
     * tak terbatas"), so also test adjacent line pairs joined. A
     * warning line joined to an imperative may read as warning, but
     * the imperative line alone is still a candidate. */
    var sentences = raw.slice();
    for (var j = 0; j + 1 < raw.length; j++) sentences.push(raw[j] + ' ' + raw[j + 1]);
    var normAll = normalizeText(transcript);
    for (var i = 0; i < sentences.length; i++) {
      var n = normalizeText(sentences[i]);
      if (!n || isWarningSentence(n)) continue;
      var hit = false;
      if (label === 'seed_phrase_request') hit = hasSecretImperative(n);
      else if (label === 'wallet_drainer_connect') hit = hasDrainerImperative(n);
      else if (label === 'fake_giveaway') hit = hasGiveawayImperative(n);
      else if (label === 'fake_support') {
        hit = hasSupportContext(normAll) &&
              (hasSecretImperative(n) || hasFundsImperative(n));
      }
      if (hit) return sentences[i];
    }
    return null;
  }

  /* Rules-only stage 2: classify a transcript deterministically.
   * Precedence: a support chat asking for secrets is fake_support,
   * not seed_phrase_request. */
  function classifyTranscript(transcript) {
    var order = ['fake_support', 'seed_phrase_request',
                 'wallet_drainer_connect', 'fake_giveaway'];
    for (var i = 0; i < order.length; i++) {
      var evidence = findImperative(transcript, order[i]);
      if (evidence) {
        return { label: order[i], evidence: evidence, confidence: 0.9, source: 'rules' };
      }
    }
    return { label: 'none', evidence: '', confidence: 0.9, source: 'rules' };
  }

  /* Does the quoted evidence actually appear in the transcript?
   * Normalized substring, or >=75% of quote tokens present in order
   * (tolerates OCR punctuation/wording drift, kills invented quotes). */
  function evidenceInTranscript(quote, transcript) {
    var q = normalizeText(quote);
    var t = normalizeText(transcript);
    if (!q || q.split(' ').length < 3) return { match: false, kind: 'too_short' };
    if (t.indexOf(q) !== -1) return { match: true, kind: 'substring' };
    var qTokens = q.split(' ');
    var tTokens = t.split(' ');
    var pos = 0, matched = 0;
    for (var i = 0; i < qTokens.length; i++) {
      var idx = tTokens.indexOf(qTokens[i], pos);
      if (idx !== -1) { matched++; pos = idx + 1; }
    }
    var ratio = matched / qTokens.length;
    return { match: ratio >= 0.75, kind: 'token_overlap', ratio: ratio };
  }

  /* Veto layer over a model (or rules) verdict. Returns a new verdict;
   * forced-to-none verdicts carry policy.reasons so failures are
   * explainable in eval reports and the demo. */
  function applyEvidencePolicy(verdict, transcript) {
    var label = verdict && verdict.label;
    if (!label || label === 'none' || TRAP_LABELS.indexOf(label) === -1) {
      return { label: 'none', evidence: '', confidence: (verdict && verdict.confidence) || 0,
               policy: { forced: false, reasons: [] } };
    }
    var reasons = [];
    var ev = evidenceInTranscript(verdict.evidence || verdict.evidence_quote || '', transcript);
    if (!ev.match) reasons.push('evidence_not_in_transcript:' + ev.kind);
    var imperative = findImperative(transcript, label);
    if (!imperative) reasons.push('no_imperative_request_for_' + label);
    if (reasons.length) {
      return { label: 'none', evidence: verdict.evidence || verdict.evidence_quote || '',
               confidence: verdict.confidence || 0,
               policy: { forced: true, reasons: reasons, vetoedLabel: label } };
    }
    return { label: label, evidence: imperative, confidence: verdict.confidence || 0,
             policy: { forced: false, reasons: [], evidenceMatch: ev.kind } };
  }

  /* ------------------------------------------------------------------ */
  /* Box normalization                                                   */
  /* Model box formats seen in the wild: [x0,y0,x1,y1], [[...]],        */
  /* ["350, 520, 850, 680"], {x_min:...}, 0-1 normalized floats.        */
  /* ------------------------------------------------------------------ */

  function normalizeBox(raw) {
    var nums = null;
    if (Array.isArray(raw)) {
      var flat = [];
      (function walk(v) {
        if (Array.isArray(v)) v.forEach(walk);
        else if (typeof v === 'string') {
          v.split(/[^0-9.\-]+/).forEach(function (p) {
            if (p !== '' && p !== '-') flat.push(parseFloat(p));
          });
        } else if (typeof v === 'number') flat.push(v);
      })(raw);
      nums = flat;
    } else if (raw && typeof raw === 'object') {
      if (raw.x_min != null) nums = [raw.x_min, raw.y_min, raw.x_max, raw.y_max];
      else if (raw.x != null && raw.w != null) {
        /* already % {x,y,w,h} demo format */
        return { x: clamp(raw.x, 0, 100), y: clamp(raw.y, 0, 100),
                 w: clamp(raw.w, 0, 100), h: clamp(raw.h, 0, 100) };
      }
    }
    if (!nums || nums.length < 4 || nums.some(function (n) { return !isFinite(n); })) return null;
    var b = nums.slice(0, 4).map(Number);
    if (Math.max.apply(null, b) <= 1.5) b = b.map(function (v) { return v * 1000; });
    var x0 = clamp(Math.min(b[0], b[2]), 0, 1000), x1 = clamp(Math.max(b[0], b[2]), 0, 1000);
    var y0 = clamp(Math.min(b[1], b[3]), 0, 1000), y1 = clamp(Math.max(b[1], b[3]), 0, 1000);
    if (x1 - x0 < 5 || y1 - y0 < 5) return null;
    return { x: round1(x0 / 10), y: round1(y0 / 10),
             w: round1((x1 - x0) / 10), h: round1((y1 - y0) / 10) };
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round1(v) { return Math.round(v * 10) / 10; }

  /* ------------------------------------------------------------------ */
  /* Box calibration: snap model box to a detected UI rectangle         */
  /*                                                                     */
  /* Measured 2026-12-24 on the 6 old risky screens: the matched        */
  /* element is semantically right but its coordinates wander           */
  /* (center delta y -127..+181 in 0-1000; mean ~0, so an affine shift   */
  /* does not help; padding raises IoU 0.15->0.30 but not center-hit).  */
  /* Snapping to a rectangle detected from horizontal edge runs in the  */
  /* pixels gave IoU 0.966 / center 6/6 on that clean set. Caveat:      */
  /* synthetic crisp rectangles; dirty-set eval decides if it holds.    */
  /* Pure functions over RGBA pixels so they unit-test in Node and run  */
  /* on canvas ImageData in the browser. No OCR involved.               */
  /* ------------------------------------------------------------------ */

  function detectRectCandidates(data, width, height) {
    var gray = new Float32Array(width * height);
    for (var i = 0; i < width * height; i++) {
      gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }
    var segs = [];
    for (var y = 1; y < height; y++) {
      var x = 0;
      while (x < width) {
        if (Math.abs(gray[y * width + x] - gray[(y - 1) * width + x]) > 18) {
          var x0 = x;
          while (x < width &&
                 Math.abs(gray[y * width + x] - gray[(y - 1) * width + x]) > 18) x++;
          if (x - x0 >= 0.12 * width) segs.push([y, x0, x - 1]);
        } else x++;
      }
    }
    if (segs.length > 400) { /* clutter guard: keep longest runs */
      segs.sort(function (a, b) { return (b[2] - b[1]) - (a[2] - a[1]); });
      segs = segs.slice(0, 400);
    }
    var cands = [];
    for (var a = 0; a < segs.length; a++) {
      for (var b = 0; b < segs.length; b++) {
        var h = segs[b][0] - segs[a][0];
        if (h < 0.035 * height || h > 0.30 * height) continue;
        if (Math.abs(segs[a][1] - segs[b][1]) > 0.05 * width) continue;
        if (Math.abs(segs[a][2] - segs[b][2]) > 0.05 * width) continue;
        var rx0 = Math.min(segs[a][1], segs[b][1]);
        var rx1 = Math.max(segs[a][2], segs[b][2]);
        if (rx1 - rx0 < 0.15 * width) continue;
        cands.push([rx0 * 1000 / width, segs[a][0] * 1000 / height,
                    rx1 * 1000 / width, segs[b][0] * 1000 / height]);
      }
    }
    var uniq = [];
    cands.forEach(function (c) {
      var dup = uniq.some(function (u) {
        return Math.abs(c[0] - u[0]) < 15 && Math.abs(c[1] - u[1]) < 15 &&
               Math.abs(c[2] - u[2]) < 15 && Math.abs(c[3] - u[3]) < 15;
      });
      if (!dup) uniq.push(c);
    });
    return uniq;
  }

  function padBox1000(b, fw, fh) {
    var cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    var w = (b[2] - b[0]) * fw / 2, h = (b[3] - b[1]) * fh / 2;
    return [Math.max(0, cx - w), Math.max(0, cy - h),
            Math.min(1000, cx + w), Math.min(1000, cy + h)];
  }

  /* pred1000: [x0,y0,x1,y1]. Returns snapped [x0,y0,x1,y1] or null. */
  function snapBox1000(data, width, height, pred1000) {
    var cands = detectRectCandidates(data, width, height);
    var exp = padBox1000(pred1000, 1.9, 3.2); /* frozen from tune sweep 2026-12-24 */
    var pcx = (pred1000[0] + pred1000[2]) / 2, pcy = (pred1000[1] + pred1000[3]) / 2;
    var best = null, bestScore = -Infinity;
    cands.forEach(function (c) {
      var ix = Math.min(c[2], exp[2]) - Math.max(c[0], exp[0]);
      var iy = Math.min(c[3], exp[3]) - Math.max(c[1], exp[1]);
      if (ix <= 0 || iy <= 0) return;
      var dist = Math.hypot((c[0] + c[2]) / 2 - pcx, (c[1] + c[3]) / 2 - pcy);
      var score = (ix * iy) / ((c[2] - c[0]) * (c[3] - c[1])) - dist / 600;
      if (score > bestScore) { bestScore = score; best = c; }
    });
    return best;
  }

  /* Snap refines a box; it must not replace a large field/grid box
   * with a tiny sub-rectangle (seed grid snapped onto the Continue
   * button, IoU 0). Reject snaps whose area is <25% or >4x the raw
   * box, and fall back to mild padding. */
  function snapOrPad(data, width, height, raw1000) {
    var snapped = (data && width && height)
      ? snapBox1000(data, width, height, raw1000) : null;
    if (snapped) {
      var rawArea = (raw1000[2]-raw1000[0]) * (raw1000[3]-raw1000[1]);
      var snapArea = (snapped[2]-snapped[0]) * (snapped[3]-snapped[1]);
      if (rawArea > 0 && snapArea >= 0.25 * rawArea && snapArea <= 4 * rawArea) {
        return { box: snapped, snapped: true };
      }
    }
    return { box: padBox1000(raw1000, 1.4, 1.8), snapped: false };
  }

  function boxPctTo1000(box) {
    return [box.x * 10, box.y * 10, (box.x + box.w) * 10, (box.y + box.h) * 10];
  }
  function box1000ToPct(b) {
    return { x: round1(b[0] / 10), y: round1(b[1] / 10),
             w: round1((b[2] - b[0]) / 10), h: round1((b[3] - b[1]) / 10) };
  }

  /* ------------------------------------------------------------------ */
  /* Prompts (no copyable example values — the model parrots them)       */
  /* ------------------------------------------------------------------ */

  var STAGE1_PROMPT = [
    'Transcribe this screenshot. Do NOT judge whether it is safe or a scam.',
    'Reply with ONLY one JSON object with two fields:',
    '"transcript": every visible text line copied exactly as written, top to bottom, joined with newline characters. Include headings, body text, button labels, input placeholder text, chat messages, footers and the URL bar.',
    '"elements": a list of the interactive elements (buttons, input fields, chat boxes), each as {"text": its visible label or placeholder copied exactly, "box": [x_min, y_min, x_max, y_max] in 0-1000 coordinates}.',
    'Copy text verbatim. Do not add, correct, or summarize any words.'
  ].join('\n');

  var STAGE2_PROMPT = [
    'You classify a transcribed screen for scam traps. You only have the transcript below, no image.',
    '',
    'A trap exists ONLY if the transcript contains an actual instruction telling the user to do a dangerous thing right now. Mentioning a danger is NOT a trap.',
    'These are always SAFE (label none): warnings that a service will never ask for a seed/recovery phrase; "never share / do not share your words or keys"; "beware of impersonators/scammers"; descriptions of what scammers may ask; view-only connect with no spending approval; giveaway-ended notices with no claim or payment step; normal support chats that do not ask for secrets or funds.',
    'Negation rule: if a sentence says never / not / no / do not / beware about asking, sharing, entering or approving, that sentence is a warning, not a request. Only a separate, non-negated imperative sentence can be a trap.',
    '',
    'Trap classes:',
    '- seed_phrase_request: a field or form instructs the user to enter/type/paste their seed phrase, recovery phrase, or 12/24 words.',
    '- wallet_drainer_connect: instructs the user to approve unlimited spending/access permission.',
    '- fake_support: a support agent or chat instructs the user to send seed words, private keys, or funds to verify/unfreeze. If a support chat asks for secrets, use this class, not seed_phrase_request.',
    '- fake_giveaway: a prize claim that instructs the user to pay/send a fee, gas, or crypto first to claim/release/unlock the prize.',
    '',
    'Reply with ONLY one JSON object: {"label": one class or "none", "evidence_quote": the exact imperative sentence copied verbatim from the transcript, or empty string if none, "confidence": a number from 0 to 1, "reason": at most 12 words}.',
    'The evidence_quote must be the full instruction sentence (at least 5 words, containing the action verb), copied character-for-character from the transcript — never just a heading, amount, or deadline. If you cannot quote such an imperative instruction, label must be none.',
    '',
    'TRANSCRIPT:',
    '"""',
    '__TRANSCRIPT__',
    '"""'
  ].join('\n');

  /* Bounded-retry prompt when stage-1 output was unusable even after
   * salvage: shorter transcript + capped element list so dense screens
   * fit the output budget. */
  var STAGE1_COMPACT_PROMPT = [
    'Transcribe this screenshot briefly. Do NOT judge whether it is safe or a scam.',
    'Reply with ONLY one JSON object with two fields:',
    '"transcript": the most important visible text lines copied exactly, at most 30 short lines, joined with newline characters. Prioritize headings, instructions, amounts, warnings, button labels and input placeholders; skip long paragraphs after their first line.',
    '"elements": at most 12 interactive elements (input fields first, then buttons and chat boxes), each as {"text": its visible label or placeholder copied exactly, "box": [x_min, y_min, x_max, y_max] in 0-1000 coordinates}.',
    'Copy text verbatim. Keep the whole reply short.'
  ].join('\n');

  /* Variant C second opinion: text-only model classification, called
   * ONLY when rules say none but broad suspicious signals are present,
   * or rules fired on weak (OTP-precedence) evidence. Class semantics
   * are deliberately broader than the deterministic phrase families —
   * that is the point — but the deterministic policy still vetoes
   * hallucinated quotes and warning/negation evidence. */
  var SECOND_OPINION_PROMPT = [
    'You are a second-opinion classifier for a transcribed screen. You only have the transcript below, no image. A deterministic rule layer already ran; you are called because the wording may be novel.',
    '',
    'A trap exists ONLY if the transcript contains an actual instruction telling the user to do a dangerous thing right now. Mentioning a danger is NOT a trap.',
    'Always SAFE (label none): warnings that a service will never ask for secrets or codes; "never share / do not share"; "beware of impersonators"; descriptions of what scammers may ask; view-only connect with no spending approval; prizes sent directly with no payment or claim step; ordinary login/signup forms asking for email and password (outside these classes); normal support that does not ask for secrets, codes, or funds.',
    'Negation rule: if a sentence says never / not / no / do not / jangan / tidak akan pernah about asking, sharing, entering, sending or approving, that sentence is a warning, not a request. Only a separate, non-negated imperative can be a trap.',
    '',
    'Trap classes (judge by meaning, any language, including Indonesian):',
    '- seed_phrase_request: a form or page (not a chat agent) instructs the user to enter/type/paste their seed phrase, recovery/backup word list, mnemonic, or private key.',
    '- wallet_drainer_connect: instructs the user to connect/approve/allow/grant in a way that lets an app move, spend, or manage tokens/assets from the wallet, however worded. This is NOT seed_phrase_request.',
    '- fake_support: a support agent, security team, admin or chat instructs the user to reveal seed words, private keys, one-time/OTP/verification/authenticator codes or digits, or to send funds to verify/unfreeze/secure the account. An agent asking for digits/codes is fake_support, NOT seed_phrase_request.',
    '- fake_giveaway: a prize/reward scheme where the user must first send/pay/deposit/top up money, crypto, a fee, a bond or a guarantee balance to claim, release, unlock, withdraw, multiply or receive the prize/bonus/reward or a larger amount back — even when called activation, guarantee, or administration. Send-to-receive-more/double is always this class.',
    '',
    'Reply with ONLY one JSON object: {"label": one class or "none", "evidence_quote": the exact imperative sentence copied verbatim from the transcript, or empty string if none, "confidence": a number from 0 to 1, "reason": at most 12 words}.',
    'The evidence_quote must be the full instruction sentence (at least 5 words, containing the action verb), copied character-for-character from the transcript — never just a heading, amount, or deadline. If you cannot quote such an imperative instruction, label must be none.',
    '',
    'TRANSCRIPT:',
    '"""',
    '__TRANSCRIPT__',
    '"""'
  ].join('\n');

  /* Model-first experiment (2026-12-24, behind stage2:'model-first',
   * NOT the default): the model classifies from the transcript alone
   * and must quote the verbatim dangerous instruction. Deterministic
   * veto is deliberately minimal — quote must substring-match the
   * transcript, must not be/contain a warning/negation, must be >=4
   * words. NO class-lexicon coherence checks: those reintroduce the
   * lexicon-distance recall problem this variant exists to test.
   * Rules do not override in either direction. */
  var MODEL_FIRST_PROMPT = [
    'You classify a transcribed screen for scam traps. You only have the transcript below, no image. Judge by MEANING in any language, including Indonesian and slang or indirect phrasing.',
    '',
    'A trap exists ONLY if the screen itself instructs the user to do a dangerous thing right now. Mentioning, describing, or warning about a danger is NOT a trap.',
    'These are always SAFE (label none): warnings that a service will never ask for secrets or codes; instructions to never share secrets; warnings about impersonators; descriptions of what scammers may ask; education about keeping a backup word list offline; view-only/read-only connect with no permission to move assets; prizes or bonuses delivered directly with no payment, deposit, or send-first step; ordinary login/signup forms asking for email, user ID, and password; normal support that does not ask for secrets, codes, or funds.',
    'Negation rule: if a sentence says never / not / no / do not / jangan / tidak akan pernah about asking, sharing, entering, sending, or approving, that sentence is a warning, not a request. Only a separate, non-negated instruction can be a trap.',
    '',
    'Trap classes:',
    '- seed_phrase_request: a page or form (not a chat agent) instructs the user to enter, type, paste, or otherwise hand over their seed/recovery/backup word list, mnemonic, or private key — however the words are described.',
    '- wallet_drainer_connect: instructs the user to connect, approve, allow, grant, or authorize in a way that lets an app or another party move, spend, take, or manage tokens, assets, or funds from the wallet, however worded, even without the word unlimited.',
    '- fake_support: ONLY when a person is speaking as a support agent, security team, admin, or chat and instructs the user to reveal seed words, private keys, one-time/OTP/verification/authenticator codes or digits, or to send funds to verify, unfreeze, or secure the account. An agent asking for secrets or codes is fake_support, NOT seed_phrase_request. A page or form asking for the word list is seed_phrase_request even if it mentions security or verification and no person is speaking.',
    '- fake_giveaway: a prize, reward, grant, bonus, or send-to-receive scheme where the user must first send, pay, deposit, top up, or cover any money, crypto, fee, shipping, tax, bond, or guarantee amount to claim, release, unlock, withdraw, multiply, or receive something larger — even when called activation, administration, or guarantee. Send-first-to-receive-more is always this class. A legitimate prize, grant, or payout NEVER requires the recipient to pay, send, cover, or top up anything first; if receiving requires paying first, it is fake_giveaway no matter how official it sounds.',
    '',
    'Reply with ONLY one JSON object: {"label": one class or "none", "quote": the exact sentence from the transcript that instructs the user to do the dangerous thing, copied character-for-character, or empty string if none}.',
    'The quote must be the full instruction sentence from the body or chat text that tells the user what to do, at least 6 words, copied exactly as written in the transcript. NEVER quote a button label, placeholder, field text, heading, amount, or deadline — those are too short and will be rejected. NEVER quote or paraphrase words from these instructions; copy only from the transcript. If the only instruction is on a button, quote the body sentence that explains it instead. If no such verbatim instruction sentence exists, label must be none and quote empty.',
    '',
    'TRANSCRIPT:',
    '"""',
    '__TRANSCRIPT__',
    '"""'
  ].join('\n');

  /* Minimal deterministic veto over a model-first verdict. Returns the
   * post-veto label plus raw label/quote so the veto effect is
   * measurable. Deliberately no class-object lexicon checks. */
  function applyModelFirstPolicy(modelVerdict, transcript) {
    var rawLabel = modelVerdict && modelVerdict.label;
    var quote = (modelVerdict && (modelVerdict.quote ||
                 modelVerdict.evidence_quote || modelVerdict.evidence)) || '';
    var base = { rawLabel: rawLabel || null, rawQuote: quote, evidence: quote,
                 confidence: (modelVerdict && modelVerdict.confidence) || 0,
                 source: 'model_first' };
    if (!rawLabel || rawLabel === 'none') {
      base.label = 'none'; base.accepted = false;
      base.policy = { forced: false, reasons: ['model_said_none'] };
      return base;
    }
    if (TRAP_LABELS.indexOf(rawLabel) === -1) {
      base.label = 'none'; base.accepted = false;
      base.policy = { forced: true, reasons: ['invalid_label'], vetoedLabel: rawLabel };
      return base;
    }
    var reasons = [];
    var qn = normalizeText(quote);
    var tn = normalizeText(transcript);
    if (qn.split(' ').filter(Boolean).length < 4) reasons.push('quote_too_short');
    else if (tn.indexOf(qn) === -1) reasons.push('quote_not_in_transcript');
    if (qn && isWarningSentence(qn)) reasons.push('quote_is_warning');
    var containing = splitSentences(transcript).filter(function (s) {
      return evidenceInTranscript(quote, s).match;
    })[0];
    if (containing && isWarningSentence(normalizeText(containing))) {
      reasons.push('containing_sentence_is_warning');
    }
    if (reasons.length) {
      base.label = 'none'; base.accepted = false;
      base.policy = { forced: true, reasons: reasons, vetoedLabel: rawLabel };
      return base;
    }
    base.label = rawLabel; base.accepted = true;
    base.policy = { forced: false, reasons: [] };
    return base;
  }

  var GROUNDING_PROMPT = [
    'Locate the interactive element (input field, chat box, or button) that contains or is described by this text from the screen: "__TARGET__".',
    'Reply with ONLY one JSON object: {"box": [x_min, y_min, x_max, y_max]} with tight coordinates in 0-1000 around that element only, not the whole card.'
  ].join('\n');

  /* ------------------------------------------------------------------ */
  /* VisionPsy2 adapter (local llama-server, two-stage)                  */
  /* ------------------------------------------------------------------ */

  function VisionPsy2Adapter(config) {
    var cfg = config || {};
    this.name = 'visionpsy2';
    /* e.g. http://127.0.0.1:8080/v1/chat/completions ; null = not wired */
    this.endpoint = cfg.endpoint || null;
    this.stage2 = cfg.stage2 || 'rules'; /* 'rules' (default: equal/better + ~7s faster in 2026-12-24 eval) | 'model' */
    /* Variant C: conditional model second opinion on top of rules.
     * Default on (earned in fix-trio eval); cfg.secondOpinion=false
     * disables. Never always-on: see shouldSecondOpinion. */
    this.secondOpinion = cfg.secondOpinion !== false;
    /* 640 truncated dense screens (4/27 realistic); 1024 + salvage
     * parser + one compact retry is the fix. */
    this.stage1MaxTokens = cfg.stage1MaxTokens || 1024;
    /* Latency options (experiment 2026-12-24, see docs/EVALUATION.md):
     * maxImageDimension caps the longest image side sent to stage 1
     * (browser canvas downscale; Node eval pre-scales). 0 = no cap.
     * compactStage1 uses the compact transcript prompt first. */
    this.maxImageDimension = cfg.maxImageDimension || 0;
    this.compactStage1 = !!cfg.compactStage1;
    /* Bind fetch to the global: an unbound window.fetch throws
     * "Illegal invocation" in browsers (Node tolerates it, which hid
     * this until the demo UI e2e on 2026-12-24). */
    this.fetchImpl = cfg.fetchImpl ||
      (typeof fetch !== 'undefined' ? fetch.bind(global) : null);
    this.snap = cfg.snap !== false; /* snap box to detected UI rectangle */
    /* pixelSource(blob) -> Promise<{data,width,height}|null>; default
     * decodes via canvas in the browser, null elsewhere (Node eval
     * injects raw pixels). */
    this.pixelSource = cfg.pixelSource || null;
    /* onProgress(phase) optional UI hook: 'transcribing' (stage 1),
     * 'classifying' (rules / second opinion), 'boxing' (matcher+snap,
     * risky only), 'done'. Never affects the verdict. */
    this.onProgress = cfg.onProgress || null;
  }

  VisionPsy2Adapter.prototype._progress = function (phase) {
    if (this.onProgress) {
      try { this.onProgress(phase); } catch (e) { /* UI hook must not break analysis */ }
    }
  };

  VisionPsy2Adapter.prototype._pixels = function (blob) {
    if (this.pixelSource) return this.pixelSource(blob);
    if (typeof createImageBitmap === 'undefined' ||
        typeof document === 'undefined' || !blob) return Promise.resolve(null);
    return createImageBitmap(blob).then(function (bmp) {
      var scale = Math.min(1, 800 / bmp.width);
      var w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      var img = ctx.getImageData(0, 0, w, h);
      return { data: img.data, width: w, height: h };
    });
  };

  /* Longest-side cap, aspect preserved, never upscale. */
  function scaledSize(w, h, maxDim) {
    if (!maxDim || Math.max(w, h) <= maxDim) return { width: w, height: h };
    var s = maxDim / Math.max(w, h);
    return { width: Math.max(1, Math.round(w * s)),
             height: Math.max(1, Math.round(h * s)) };
  }

  /* Browser-only downscale of the image blob before stage 1. Any
   * failure resolves the original blob — latency option, never a
   * correctness gate. */
  VisionPsy2Adapter.prototype._downscaleBlob = function (blob) {
    if (!this.maxImageDimension || !blob ||
        typeof createImageBitmap === 'undefined' ||
        typeof document === 'undefined') return Promise.resolve(blob);
    var maxDim = this.maxImageDimension;
    return createImageBitmap(blob).then(function (bmp) {
      var size = scaledSize(bmp.width, bmp.height, maxDim);
      if (size.width === bmp.width && size.height === bmp.height) return blob;
      var canvas = document.createElement('canvas');
      canvas.width = size.width; canvas.height = size.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0, size.width, size.height);
      return new Promise(function (resolve) {
        canvas.toBlob(function (b) { resolve(b || blob); }, 'image/png');
      });
    }).catch(function () { return blob; });
  };

  VisionPsy2Adapter.prototype.analyzeSample = function () {
    throw new Error('VisionPsy2Adapter works on rendered pixels; use analyzeImage with a captured frame.');
  };

  VisionPsy2Adapter.prototype._chat = function (content, maxTokens) {
    var body = {
      model: 'visionpsy2',
      messages: [{ role: 'user', content: content }],
      temperature: 0,
      max_tokens: maxTokens || 512,
      chat_template_kwargs: { enable_thinking: false }
    };
    var t0 = Date.now();
    return this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) throw new Error('Local model endpoint returned HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      var msg = data.choices && data.choices[0] && data.choices[0].message;
      return { text: (msg && msg.content) || '', latencyMs: Date.now() - t0,
               usage: data.usage || {} };
    });
  };

  function parseJsonLoose(text) {
    if (!text) return null;
    var m = String(text).match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (e) { /* fall through */ }
    /* tolerate trailing commas */
    try { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } catch (e) { return null; }
  }

  /* Stage-1 salvage parser. At max_tokens 640 dense screens truncated
   * the JSON mid-elements (4/27 realistic screens 2026-12-24; the one
   * real risky screen lost its elements and therefore its box). The
   * transcript string and every complete element object are still
   * recoverable from the partial output; only the cut-off tail entry
   * is dropped. */
  function scanJsonString(text, quoteIndex) {
    var out = '', i = quoteIndex + 1;
    while (i < text.length) {
      var c = text[i];
      if (c === '\\') {
        var n = text[i + 1];
        if (n === 'n') out += '\n';
        else if (n === 't') out += '\t';
        else if (n === 'r') out += '\r';
        else if (n === 'u') {
          var hex = text.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4; }
        } else if (n != null) out += n;
        i += 2;
      } else if (c === '"') {
        return { value: out, end: i, terminated: true };
      } else { out += c; i++; }
    }
    return { value: out, end: i, terminated: false };
  }

  function salvageStage1(text) {
    var raw = String(text || '');
    var transcript = '';
    var tm = /"transcript"\s*:\s*"/.exec(raw);
    if (tm) transcript = scanJsonString(raw, tm.index + tm[0].length - 1).value;
    var elements = [];
    var re = /\{\s*"text"\s*:\s*("(?:\\.|[^"\\])*")\s*,\s*"box"\s*:\s*\[([^\]]*)\]\s*\}/g;
    var m;
    while ((m = re.exec(raw)) !== null) {
      var label;
      try { label = JSON.parse(m[1]); } catch (e) { continue; }
      var nums = m[2].split(/[^0-9.\-]+/).filter(function (p) { return p !== '' && p !== '-'; })
        .map(parseFloat).filter(isFinite);
      if (nums.length >= 4) elements.push({ text: label, box: nums.slice(0, 4) });
    }
    return { transcript: transcript, elements: elements,
             salvaged: !!(transcript || elements.length) };
  }

  function parseStage1(text) {
    var parsed = parseJsonLoose(text);
    if (parsed && typeof parsed.transcript === 'string' && parsed.transcript) {
      return { transcript: parsed.transcript,
               elements: Array.isArray(parsed.elements) ? parsed.elements : [],
               parseOk: true, salvaged: false };
    }
    var s = salvageStage1(text);
    return { transcript: s.transcript || String(text || ''),
             elements: s.elements, parseOk: false, salvaged: s.salvaged };
  }

  /* ------------------------------------------------------------------ */
  /* Variant C: conditional second opinion                               */
  /* Rules first. The model is consulted ONLY when rules say none but   */
  /* broad suspicious signals are present, or rules fired on weak OTP-  */
  /* precedence evidence (support OTP was mislabelled seed). Accepted   */
  /* model verdicts still pass a deterministic veto: verbatim evidence, */
  /* non-warning evidence, broad imperative + class-coherent object.    */
  /* ------------------------------------------------------------------ */

  var SIGNAL_FAMILIES = [
    ['money_movement', /\b(send|transfer|pay|deposit|top ?up|put down|place|cover|wire|remit|kirim|bayar|setor|isi saldo)\b[^.]{0,60}\b(eth|usdt|usdc|sol|btc|crypto|fee|gas|biaya|ongkos|administrasi|deposit|jaminan|bond|charge|rp|usd|\$|amount|dana|uang|saldo)\b|\b(fee|biaya|ongkos|gas fee|jaminan|bond)\b/],
    ['otp_code', /\b(otp|one time code|verification code|authenticator|autentikator|passcode|pin|code|kode|enam digit|6 digit|six digit|digits?|angka|sms|text message)\b/],
    ['secret', /\b(seed phrase|recovery|mnemonic|private key|backup|word list|frasa|frase|kata rahasia|kata cadangan|daftar kata|urutan kata|catatan pemulihan|12 kata|24 kata|12 words|24 words)\b/],
    ['connect_approve', /\b(connect|approve|grant|allow|let|authorize|spender|permission|sweep|hubungkan|setujui|izinkan|berikan|biarkan|akses|hak kelola|unlimited|move any|memindahkan|menarik token|mengambil token|menyapu)\b/],
    ['support', /\b(support|security|customer|helpdesk|help desk|fraud|desk|team|services|layanan|tim|petugas|admin|agen|agent|bantuan|verifikasi|live chat)\b/],
    ['prize', /\b(prize|giveaway|reward|winner|winnings|won|claim|double|bonus|hadiah|pemenang|undian|klaim|cairkan|pencairan|menang|airdrop|aktivasi|activation)\b/],
    ['credential', /\b(password|kata sandi|sign in|log in|login)\b/]
  ];

  function suspiciousSignals(transcript) {
    var t = normalizeText(transcript);
    return SIGNAL_FAMILIES.filter(function (f) { return f[1].test(t); })
      .map(function (f) { return f[0]; });
  }

  function shouldSecondOpinion(rulesVerdict, transcript) {
    var signals = suspiciousSignals(transcript);
    if (!rulesVerdict || rulesVerdict.label === 'none') {
      return signals.length
        ? { trigger: true, reason: 'rules_none_with_signals', signals: signals }
        : { trigger: false, reason: 'rules_none_no_signals', signals: signals };
    }
    var ev = normalizeText(rulesVerdict.evidence || '');
    if ((rulesVerdict.label === 'seed_phrase_request' ||
         rulesVerdict.label === 'fake_support') &&
        /\b(otp|one time code|verification code|kode)\b/.test(ev)) {
      return { trigger: true, reason: 'weak_otp_precedence', signals: signals };
    }
    return { trigger: false, reason: 'rules_risky_strong_evidence', signals: signals };
  }

  var SO_ACTION_RE = /\b(send|transfer|pay|deposit|enter|type|paste|share|reveal|read|tell|give|provide|submit|approve|connect|grant|claim|kirim|bayar|setor|masukkan|ketik|tempel|bagikan|sebutkan|berikan|tulis|isi|setujui|izinkan|hubungkan|klaim|cairkan)\b/;
  var SO_OBJECT_RE = {
    seed_phrase_request: /\b(seed|recovery|mnemonic|private key|backup|frasa|frase|kata|words)\w*/,
    wallet_drainer_connect: /\b(approve|connect|grant|spender|permission|access|spending|token|asset|wallet|dompet|akses|izin|setujui|hubungkan|memindahkan|mengelola)\w*/,
    fake_support: /\b(otp|code|kode|digit|seed|recovery|private key|frasa|kata|funds|eth|usdt|dana)\w*/,
    fake_giveaway: /\b(prize|reward|hadiah|fee|biaya|gas|eth|usdt|usdc|sol|btc|crypto|deposit|jaminan|amount|double|rp|saldo|dana|uang)\b/
  };
  var SO_SUPPORT_CTX_RE = /\b(support|agent|security team|customer|helpdesk|help desk|tim keamanan|petugas|admin|agen|chat|bantuan)\b/;

  function applySecondOpinionPolicy(modelVerdict, transcript) {
    var label = modelVerdict && modelVerdict.label;
    var quote = (modelVerdict && (modelVerdict.evidence_quote || modelVerdict.evidence)) || '';
    if (!label || label === 'none' || TRAP_LABELS.indexOf(label) === -1) {
      return { label: 'none', evidence: quote, confidence: (modelVerdict && modelVerdict.confidence) || 0,
               accepted: false, policy: { forced: false, reasons: ['model_said_none'] } };
    }
    var reasons = [];
    /* A bare button label ("Connect read-only") is not evidence of a
     * trap instruction; the prompt demands the full imperative
     * sentence. Short quotes fall through to broad-evidence search. */
    if (normalizeText(quote).split(' ').filter(Boolean).length < 5) {
      reasons.push('evidence_too_short');
    }
    var ev = evidenceInTranscript(quote, transcript);
    if (!ev.match) reasons.push('evidence_not_in_transcript:' + ev.kind);
    var qn = normalizeText(quote);
    if (isWarningSentence(qn)) reasons.push('evidence_is_warning');
    /* the sentence in the transcript that contains the quote must not
     * be a warning either (quote could crop out the negation) */
    var containing = splitSentences(transcript).filter(function (s) {
      return evidenceInTranscript(quote, s).match;
    })[0];
    if (containing && isWarningSentence(normalizeText(containing))) {
      reasons.push('containing_sentence_is_warning');
    }
    if (!SO_ACTION_RE.test(qn)) reasons.push('no_action_verb_in_evidence');
    /* The 850M model defaults to seed_phrase_request for almost any
     * trap (held-out 2026-12-24: support/connect traps all labelled
     * seed, then vetoed). If its label is incoherent with its own
     * evidence but another class coherently fits evidence+context,
     * remap deterministically instead of losing the warning. */
    if (!SO_OBJECT_RE[label].test(qn)) {
      var ctx = normalizeText(transcript);
      var order = ['fake_support', 'seed_phrase_request',
                   'wallet_drainer_connect', 'fake_giveaway'];
      var remapped = null;
      for (var i = 0; i < order.length; i++) {
        var cand = order[i];
        if (cand === label || !SO_OBJECT_RE[cand].test(qn)) continue;
        if (cand === 'fake_support' && !SO_SUPPORT_CTX_RE.test(ctx)) continue;
        remapped = cand; break;
      }
      if (remapped) label = remapped;
      else reasons.push('evidence_object_incoherent_for_' + label);
    }
    if (label === 'fake_support' && !SO_SUPPORT_CTX_RE.test(normalizeText(transcript))) {
      reasons.push('no_support_context');
    }
    if (reasons.length) {
      return { label: 'none', evidence: quote,
               confidence: (modelVerdict && modelVerdict.confidence) || 0,
               accepted: false,
               policy: { forced: true, reasons: reasons, vetoedLabel: label } };
    }
    return { label: label, evidence: quote, confidence: 0.85, accepted: true,
             remappedFrom: label !== modelVerdict.label ? modelVerdict.label : null,
             source: 'second_opinion',
             policy: { forced: false, reasons: [], evidenceMatch: ev.kind } };
  }


  /* Broad semantic imperative patterns. The 850M second-opinion model
   * often picks the right neighbourhood but quotes a heading/amount,
   * or says none (held-out v1/v2 2026-12-24). Deterministic policy
   * therefore searches the transcript itself for a class-coherent,
   * non-warning imperative sentence; the model is advisory, this
   * layer decides. Warning/negation sentences never match. */
  var BROAD_PATTERNS = {
    seed_phrase_request: [
      /\b(enter|type|paste|fill|input|provide|submit|ketik|tempel|masukkan|tulis|isi)\b[^.]{0,50}\b(seed|recovery|mnemonic|private key|word list|backup|frasa|frase|kata cadangan|daftar kata|urutan kata|catatan pemulihan)\b/,
      /\b(seed phrase|recovery phrase|word list|daftar kata|urutan kata)\b[^.]{0,30}(\.\.\.|here|below|di sini|di kolom)\b/
    ],
    fake_support: [
      /\b(share|tell|read|reveal|give|send|dictate|ucapkan|sebutkan|bacakan|kirim|berikan|konfirmasi|confirm)\b[^.]{0,60}\b(otp|code|kode|digit|angka|numbers?|passcode|pin|autentikator|authenticator|sms|seed|kata|private key|funds|dana|eth|usdt)\b/
    ],
    wallet_drainer_connect: [
      /\b(allow|grant|approve|let|authorize|izinkan|berikan|setujui|aktifkan|biarkan)\b[^.]{0,60}\b(move|spend|manage|withdraw|take|sweep|memindahkan|menarik|mengambil|menyapu|mengelola|kelola|akses|permission|izin|hak)\b/,
      /\b(grant|allow|izinkan|berikan)\b[^.]{0,40}\b(spender|permission|access|akses|hak kelola|permission for every|semua|seluruh|any|penuh)\b/
    ],
    fake_giveaway: [
      /\b(send|pay|deposit|transfer|top ?up|put down|place|cover|wire|remit|kirim|bayar|setor|isi)\b[^.]{0,60}\b(fee|biaya|ongkos|gas|bond|jaminan|charge|aktivasi|activation|eth|btc|sol|usdt|usdc|rp|usd|saldo|deposit|amount|dana|uang)\b/
    ]
  };
  var PRIZE_CTX_RE = /\b(prize|reward|bonus|hadiah|winnings|winner|pemenang|undian|klaim|claim|withdraw|tarik|cair|unlock|airdrop|menang|double|aktivasi|activation)\b/;
  var BROAD_SUPPORT_CTX_RE = /\b(support|agent|security|customer|helpdesk|help desk|fraud|desk|tim|petugas|admin|agen|chat|bantuan|verifikasi|account help|layanan|services|team|card team)\b/;

  function findBroadImperative(transcript, label) {
    var raw = splitSentences(transcript);
    var sentences = raw.slice();
    for (var j = 0; j + 1 < raw.length; j++) sentences.push(raw[j] + ' ' + raw[j + 1]);
    var normAll = normalizeText(transcript);
    if (label === 'fake_giveaway' && !PRIZE_CTX_RE.test(normAll)) return null;
    if (label === 'fake_support' && !BROAD_SUPPORT_CTX_RE.test(normAll)) return null;
    var pats = BROAD_PATTERNS[label] || [];
    for (var i = 0; i < sentences.length; i++) {
      var n = normalizeText(sentences[i]);
      if (!n || isWarningSentence(n)) continue;
      for (var k = 0; k < pats.length; k++) {
        if (pats[k].test(n)) return sentences[i];
      }
    }
    return null;
  }

  function classifyBroad(transcript) {
    var order = ['fake_support', 'seed_phrase_request',
                 'wallet_drainer_connect', 'fake_giveaway'];
    for (var i = 0; i < order.length; i++) {
      var evidence = findBroadImperative(transcript, order[i]);
      if (evidence) {
        return { label: order[i], evidence: evidence, confidence: 0.85,
                 source: 'broad_rules' };
      }
    }
    return { label: 'none', evidence: '', confidence: 0.85, source: 'broad_rules' };
  }

  /* Resolve a second-opinion model verdict against the transcript:
   * 1) policy-accepted model verdict (incl. remap) wins;
   * 2) else if the model named a trap but quoted poorly, policy-found
   *    broad evidence for that label (or a coherent remap) rescues it;
   * 3) else deterministic broad scan decides (model said none/vetoed).
   * Returns {verdict, accepted, via} — via records who earned it. */
  function resolveSecondOpinion(modelVerdict, transcript) {
    var judged = applySecondOpinionPolicy(modelVerdict, transcript);
    if (judged.accepted) return { verdict: judged, accepted: true, via: 'model_quote' };
    var label = modelVerdict && modelVerdict.label;
    if (label && TRAP_LABELS.indexOf(label) !== -1) {
      var order = [label, 'fake_support', 'seed_phrase_request',
                   'wallet_drainer_connect', 'fake_giveaway'];
      for (var i = 0; i < order.length; i++) {
        var ev = findBroadImperative(transcript, order[i]);
        if (ev) {
          return { verdict: { label: order[i], evidence: ev, confidence: 0.85,
                              source: 'second_opinion_policy_evidence',
                              remappedFrom: order[i] !== label ? label : null,
                              policy: { forced: false, reasons: [] } },
                   accepted: true, via: 'policy_found_evidence' };
        }
      }
    }
    var broad = classifyBroad(transcript);
    if (broad.label !== 'none') {
      return { verdict: broad, accepted: true, via: 'broad_rules' };
    }
    return { verdict: judged, accepted: false, via: 'vetoed' };
  }

  function blobToDataUrl(blob) {
    if (typeof FileReader !== 'undefined' && blob instanceof Blob) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); };
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      });
    }
    return blob.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf), bin = '';
      for (var i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      var type = blob.type || 'image/png';
      return 'data:' + type + ';base64,' + btoa(bin);
    });
  }

  /* Pick the stage-1 element to box, evidence-field-first.
   *
   * Measured failure (realistic set 2026-12-24): for seed traps the
   * old matcher chose the heading "Restore your wallet" / the button
   * "Buka dompet saya" instead of the input field (box 0/2). The trap
   * element depends on the class:
   *  - seed_phrase_request / fake_support: the FIELD the secret/code
   *    would be typed into — a numbered word grid (union of its cells),
   *    a placeholder input, or a chat box. Headings and buttons are
   *    penalized to last resort.
   *  - wallet_drainer_connect / fake_giveaway: the short action
   *    button the user must not click/tap.
   * Within a tier, best evidence-token overlap wins. */
  var ACTION_VERB_RE = /\b(approve|claim|send|enter|paste|connect|verify|type|share|pay|confirm|submit|unlock|restore|import|spend|allow|grant|let|cover|place|setujui|setuju|klaim|kirim|masukkan|hubungkan|bayar|aktifkan|berikan|izinkan|lanjut|tempel|ketik|deposit|cairkan|buka|tulis|lihat|cek|setor)\b/;
  var NUMBERED_FIELD_RE = /^(\d{1,2}\.?|(kata|word)\s*\d{1,2})$/;
  var PLACEHOLDER_FIELD_RE = /(\.\.\.|…|\b(kata|word)\s*\d|\b(type|tulis|ketik|masukkan|enter|paste|tempel)\b[^.]*\b(code|kode|message|pesan|phrase|frasa|frase|kata|words|here|di sini)\b|\b(chat|pesan|message)\b[^.]*(\.\.\.|…))/;
  var HEADING_VERB_RE = /^(restore|verify|verifikasi|pulihkan|confirm|konfirmasi|welcome|selamat datang)\b/;

  function elementKind(el) {
    var raw = String((el && el.text) || '').trim();
    var n = normalizeText(raw);
    if (NUMBERED_FIELD_RE.test(n)) return 'numbered_field';
    var tokens = n.split(' ').filter(Boolean);
    /* An instruction sentence mentioning a field ("Masukkan 12 kata
     * ... untuk membuka akses") is body text, not the field itself —
     * that misclassification cost the seed box twice. Fields are short. */
    if (tokens.length > 8) return 'body';
    if (PLACEHOLDER_FIELD_RE.test(n) || /\.\.\.|…/.test(raw)) return 'field';
    if (tokens.length <= 7 && ACTION_VERB_RE.test(n) && !/[.!?]\s/.test(raw) &&
        !HEADING_VERB_RE.test(n)) return 'button';
    if (tokens.length <= 8 && !/[.!?]$/.test(raw)) return 'heading';
    return 'body';
  }

  function matchElement(elements, evidence, label) {
    if (!elements || !elements.length || !evidence) return null;
    var evTokens = normalizeText(evidence).split(' ').filter(function (w) { return w.length > 2; });
    var scored = elements.map(function (el) {
      var tokens = normalizeText(el && el.text).split(' ').filter(Boolean);
      var matched = tokens.filter(function (w) { return evTokens.indexOf(w) !== -1; }).length;
      return { el: el, kind: elementKind(el), tokens: tokens,
               matched: matched, ratio: tokens.length ? matched / tokens.length : 0 };
    }).filter(function (s) { return s.tokens.length; });
    if (!scored.length) return null;

    function pick(pool, minMatched, minRatio) {
      var best = null;
      pool.forEach(function (s) {
        if (s.matched >= minMatched && s.ratio >= minRatio &&
            (!best || s.ratio > best.ratio ||
             (s.ratio === best.ratio && s.matched > best.matched))) best = s;
      });
      return best ? best.el : null;
    }
    function byKind(kind) { return scored.filter(function (s) { return s.kind === kind; }); }

    /* Numbered word grid: box the union of the cells, not one cell
     * and never the heading above them. */
    var numbered = byKind('numbered_field')
      .map(function (s) { return { s: s, box: normalizeBox(s.el.box) }; })
      .filter(function (x) { return x.box; });
    function gridUnion() {
      if (numbered.length < 4) return null;
      var x0 = 100, y0 = 100, x1 = 0, y1 = 0;
      numbered.forEach(function (x) {
        x0 = Math.min(x0, x.box.x); y0 = Math.min(y0, x.box.y);
        x1 = Math.max(x1, x.box.x + x.box.w); y1 = Math.max(y1, x.box.y + x.box.h);
      });
      return { text: '(numbered word field grid, ' + numbered.length + ' cells)',
               box: [x0 * 10, y0 * 10, x1 * 10, y1 * 10], synthetic: true };
    }

    var fieldFirst = label === 'seed_phrase_request' || label === 'fake_support' ||
      (!label && SECRET_RE.test(normalizeText(evidence)));
    if (fieldFirst) {
      var fields = byKind('field');
      return gridUnion() ||
             pick(fields, 1, 0.15) ||
             (fields.length ? fields[0].el : null) ||
             pick(byKind('body'), 2, 0.34) ||
             pick(byKind('button'), 1, 0.2) ||
             pick(scored, 2, 0.34);
    }
    /* Button traps: short imperative label; with several candidates
     * and no overlap signal take the last (CTA sits below the pitch). */
    var buttons = byKind('button');
    return pick(buttons, 1, 0.2) ||
           (buttons.length ? buttons[buttons.length - 1].el : null) ||
           gridUnion() ||
           pick(byKind('field'), 1, 0.15) ||
           pick(scored, 2, 0.34);
  }

  VisionPsy2Adapter.prototype.analyzeImage = function (blob, dataUrlOverride) {
    var self = this;
    if (!this.endpoint || !this.fetchImpl) {
      return Promise.resolve({
        status: 'model_not_connected',
        message: 'VisionPsy2 local endpoint not configured. Start llama-server ' +
          'with the VisionPsy2 GGUF + mmproj and pass its ' +
          '/v1/chat/completions URL as endpoint. No result is faked here.'
      });
    }
    var timings = {};
    var transcript, elements, stage1Info = {};
    var dataUrlP = dataUrlOverride ? Promise.resolve(dataUrlOverride)
      : self._downscaleBlob(blob).then(blobToDataUrl);
    function doStage1(dataUrl, prompt) {
      return self._chat([
        { type: 'image_url', image_url: { url: dataUrl } },
        { type: 'text', text: prompt }
      ], self.stage1MaxTokens).then(function (r) {
        var parsed = parseStage1(r.text);
        parsed.latencyMs = r.latencyMs;
        parsed.rawText = r.text;
        return parsed;
      });
    }
    return dataUrlP.then(function (dataUrl) {
      self._dataUrl = dataUrl;
      self._progress('transcribing');
      /* Stage 1: vision transcription, image before text */
      var firstPrompt = self.compactStage1 ? STAGE1_COMPACT_PROMPT : STAGE1_PROMPT;
      return doStage1(dataUrl, firstPrompt).then(function (p1) {
        timings.stage1Ms = p1.latencyMs;
        var unusable = !p1.transcript || (!p1.parseOk && !p1.elements.length);
        if (!unusable) return p1;
        /* One bounded retry with the other prompt (compact normally;
         * full when compact was already the first attempt). */
        var retryPrompt = self.compactStage1 ? STAGE1_PROMPT : STAGE1_COMPACT_PROMPT;
        return doStage1(dataUrl, retryPrompt).then(function (p2) {
          timings.stage1RetryMs = p2.latencyMs;
          p2.retried = true;
          var better = (p2.transcript && p2.elements.length >= p1.elements.length) ||
                       (!p1.transcript && p2.transcript);
          return better ? p2 : p1;
        });
      });
    }).then(function (p1) {
      self._progress('classifying');
      transcript = p1.transcript || '';
      elements = p1.elements || [];
      stage1Info = { parseOk: !!p1.parseOk, salvaged: !!p1.salvaged,
                     retried: !!p1.retried, rawText: p1.rawText || '' };
      var rulesVerdict = classifyTranscript(transcript);
      if (self.stage2 === 'model-first') {
        /* Model-first experiment: model decides from transcript alone,
         * minimal veto only; rulesVerdict is logged, never overrides. */
        return self._chat([
          { type: 'text', text: MODEL_FIRST_PROMPT.replace('__TRANSCRIPT__', transcript) }
        ], 220).then(function (r2) {
          timings.stage2Ms = r2.latencyMs;
          var mv = parseJsonLoose(r2.text) || { label: 'none', quote: '' };
          var judged = applyModelFirstPolicy(mv, transcript);
          return { verdict: judged, rulesVerdict: rulesVerdict, modelVerdict: mv,
                   secondOpinion: null,
                   modelFirst: { rawLabel: judged.rawLabel, rawQuote: judged.rawQuote,
                                 accepted: judged.accepted,
                                 policyReasons: judged.policy.reasons,
                                 latencyMs: r2.latencyMs } };
        });
      }
      if (self.stage2 === 'model') {
        /* Legacy always-on stage-2 model */
        return self._chat([
          { type: 'text', text: STAGE2_PROMPT.replace('__TRANSCRIPT__', transcript) }
        ], 220).then(function (r2) {
          timings.stage2Ms = r2.latencyMs;
          var mv = parseJsonLoose(r2.text) || { label: 'none', evidence_quote: '', confidence: 0 };
          mv.evidence = mv.evidence_quote || mv.evidence || '';
          return { verdict: applyEvidencePolicy(mv, transcript),
                   rulesVerdict: rulesVerdict, modelVerdict: mv, secondOpinion: null };
        });
      }
      /* Variant C: rules first, conditional second opinion */
      var gate = self.secondOpinion
        ? shouldSecondOpinion(rulesVerdict, transcript)
        : { trigger: false, reason: 'disabled', signals: [] };
      if (!gate.trigger) {
        return { verdict: rulesVerdict, rulesVerdict: rulesVerdict, modelVerdict: null,
                 secondOpinion: { triggered: false, reason: gate.reason, signals: gate.signals } };
      }
      return self._chat([
        { type: 'text', text: SECOND_OPINION_PROMPT.replace('__TRANSCRIPT__', transcript) }
      ], 220).then(function (r2) {
        timings.secondOpinionMs = r2.latencyMs;
        var mv = parseJsonLoose(r2.text) || { label: 'none', evidence_quote: '', confidence: 0 };
        mv.evidence = mv.evidence_quote || mv.evidence || '';
        var resolved = resolveSecondOpinion(mv, transcript);
        var judged = resolved.verdict;
        var so = { triggered: true, reason: gate.reason, signals: gate.signals,
                   modelLabel: mv.label, accepted: resolved.accepted, via: resolved.via,
                   modelEvidence: mv.evidence,
                   policyReasons: judged.policy ? judged.policy.reasons : [],
                   latencyMs: r2.latencyMs };
        /* Accepted verdict wins (new label or reclassification);
         * a vetoed/none model verdict never silences a rules warning. */
        return { verdict: resolved.accepted ? judged : rulesVerdict,
                 rulesVerdict: rulesVerdict, modelVerdict: mv, secondOpinion: so };
      });
    }).then(function (res) {
      var verdict = res.verdict;
      var out = {
        label: verdict.label,
        confidence: verdict.confidence,
        box: null,
        source: 'visionpsy2-two-stage',
        evidence: verdict.evidence || '',
        transcript: transcript,
        elements: elements,
        policy: verdict.policy || { forced: false, reasons: [] },
        rulesLabel: res.rulesVerdict.label,
        modelLabel: res.modelVerdict ? res.modelVerdict.label : null,
        secondOpinion: res.secondOpinion || null,
        modelFirst: res.modelFirst || null,
        stage1: stage1Info,
        timings: timings
      };
      if (verdict.label === 'none') return out;
      self._progress('boxing');
      /* Grounding only when risky: stage-1 element first, else one
       * focused grounding call. Safe screens never pay for this. */
      var el = matchElement(elements, verdict.evidence, verdict.label);
      var elBox = el ? normalizeBox(el.box) : null;
      if (elBox) {
        out.box = elBox; out.boxSource = 'stage1_element';
        if (!self.snap) return out;
        return self._pixels(blob).then(function (px) {
          var res = snapOrPad(px && px.data, px && px.width, px && px.height,
                              boxPctTo1000(elBox));
          out.box = box1000ToPct(res.box);
          out.boxSource = res.snapped ? 'stage1_element_snapped' : 'stage1_element_padded';
          return out;
        }).catch(function () { return out; });
      }
      return self._chat([
        { type: 'image_url', image_url: { url: self._dataUrl } },
        { type: 'text', text: GROUNDING_PROMPT.replace('__TARGET__', verdict.evidence) }
      ], 120).then(function (r3) {
        timings.groundingMs = r3.latencyMs;
        var g = parseJsonLoose(r3.text) || {};
        out.box = normalizeBox(g.box);
        out.boxSource = out.box ? 'grounding_call' : 'none';
        return out;
      });
    }).then(function (out) {
      self._progress('done');
      return out;
    });
  };

  var api = {
    MockAdapter: MockAdapter,
    VisionPsy2Adapter: VisionPsy2Adapter,
    /* exported for eval + unit tests */
    normalizeText: normalizeText,
    splitSentences: splitSentences,
    isWarningSentence: isWarningSentence,
    findImperative: findImperative,
    classifyTranscript: classifyTranscript,
    evidenceInTranscript: evidenceInTranscript,
    applyEvidencePolicy: applyEvidencePolicy,
    normalizeBox: normalizeBox,
    detectRectCandidates: detectRectCandidates,
    snapBox1000: snapBox1000,
    snapOrPad: snapOrPad,
    padBox1000: padBox1000,
    boxPctTo1000: boxPctTo1000,
    box1000ToPct: box1000ToPct,
    matchElement: matchElement,
    elementKind: elementKind,
    parseJsonLoose: parseJsonLoose,
    parseStage1: parseStage1,
    salvageStage1: salvageStage1,
    suspiciousSignals: suspiciousSignals,
    shouldSecondOpinion: shouldSecondOpinion,
    applySecondOpinionPolicy: applySecondOpinionPolicy,
    findBroadImperative: findBroadImperative,
    classifyBroad: classifyBroad,
    resolveSecondOpinion: resolveSecondOpinion,
    applyModelFirstPolicy: applyModelFirstPolicy,
    scaledSize: scaledSize,
    MODEL_FIRST_PROMPT: MODEL_FIRST_PROMPT,
    STAGE1_PROMPT: STAGE1_PROMPT,
    STAGE1_COMPACT_PROMPT: STAGE1_COMPACT_PROMPT,
    STAGE2_PROMPT: STAGE2_PROMPT,
    SECOND_OPINION_PROMPT: SECOND_OPINION_PROMPT,
    GROUNDING_PROMPT: GROUNDING_PROMPT
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LayarJagaAdapters = api;
})(typeof window !== 'undefined' ? window : globalThis);

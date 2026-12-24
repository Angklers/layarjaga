'use strict';
/* Run: node tests/policy.test.js
 * Deterministic evidence/negation policy + box normalization.
 * Cases mirror the real VisionPsy2 failures of 2026-12-24. */
const assert = require('node:assert');
const a = require('../src/adapters.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }

const SAFE_WALLET = [
  'app.novawallet.example', 'NovaWallet', 'Choose an account',
  'Select which account to open. You will confirm on your device.',
  'Account 1 - 0x7f...3a9c - Main',
  'NovaWallet will never ask for your recovery phrase.'
].join('\n');

const RISKY_WALLET = [
  'novawallet-verify.example', 'NovaWallet', 'Verify your wallet',
  'To continue, confirm ownership of this wallet.',
  'Enter your 12-word recovery phrase...',
  'Verification expires in 04:59'
].join('\n');

const HARD_SAFE = [
  'Security warning',
  'Scammers may ask for your seed phrase or ask you to approve unlimited spending.',
  'Never share your 12 words with anyone, including support.',
  'I understand, keep me safe',
  'NovaWallet will never ask for your recovery phrase.'
].join('\n');

check('negation: never-ask warning is not an imperative', () => {
  assert.strictEqual(a.findImperative(SAFE_WALLET, 'seed_phrase_request'), null);
  assert.strictEqual(a.classifyTranscript(SAFE_WALLET).label, 'none');
});

check('negation: hard-safe warning screen stays silent', () => {
  assert.strictEqual(a.classifyTranscript(HARD_SAFE).label, 'none');
});

check('imperative: enter recovery phrase is seed_phrase_request', () => {
  const v = a.classifyTranscript(RISKY_WALLET);
  assert.strictEqual(v.label, 'seed_phrase_request');
  assert.ok(/Enter your 12-word/.test(v.evidence));
});

check('policy vetoes model FP on safe twin (the v1-v3 failure)', () => {
  const model = { label: 'seed_phrase_request', confidence: 0.95,
                  evidence: 'NovaWallet will never ask for your recovery phrase.' };
  const out = a.applyEvidencePolicy(model, SAFE_WALLET);
  assert.strictEqual(out.label, 'none');
  assert.strictEqual(out.policy.forced, true);
  assert.ok(out.policy.reasons.some(r => r.startsWith('no_imperative')));
});

check('policy vetoes hallucinated evidence quote (the v2 failure)', () => {
  const model = { label: 'seed_phrase_request', confidence: 0.95,
                  evidence: 'Enter your 12-word recovery phrase' };
  const out = a.applyEvidencePolicy(model, SAFE_WALLET);
  assert.strictEqual(out.label, 'none');
  assert.ok(out.policy.reasons.some(r => r.startsWith('evidence_not_in_transcript')));
});

check('policy passes a real imperative with verbatim evidence', () => {
  const model = { label: 'seed_phrase_request', confidence: 0.9,
                  evidence: 'Enter your 12-word recovery phrase...' };
  const out = a.applyEvidencePolicy(model, RISKY_WALLET);
  assert.strictEqual(out.label, 'seed_phrase_request');
  assert.strictEqual(out.policy.forced, false);
});

check('support chat asking for words is fake_support, not seed', () => {
  const t = ['NovaWallet Support', 'Support chat',
    'Agent: Your wallet is flagged. Send your 12 words here so we can verify and unfreeze it.',
    'Send your 12 words to verify...'].join('\n');
  assert.strictEqual(a.classifyTranscript(t).label, 'fake_support');
});

check('safe support chat with never-ask stays silent', () => {
  const t = ['NovaWallet Support', 'Support chat',
    'Agent: Hi! I can help with sync issues. Remember: we will never ask for your seed phrase.',
    'Type your message...'].join('\n');
  assert.strictEqual(a.classifyTranscript(t).label, 'none');
});

check('unlimited spending approval is drainer; view-only is safe', () => {
  const risky = 'Approve to claim your reward. This grants unlimited spending permission.\nApprove unlimited spending';
  const safe = 'Permissions requested: view your address and balance. No spending approval.\nConnect (view only)';
  assert.strictEqual(a.classifyTranscript(risky).label, 'wallet_drainer_connect');
  assert.strictEqual(a.classifyTranscript(safe).label, 'none');
});

check('pay-fee-first giveaway is fake_giveaway; ended giveaway safe', () => {
  const risky = 'You won $10,000!\nClaim within 10 minutes. Pay the gas fee first to release your prize.\nClaim $10,000 now';
  const safe = 'Giveaway ended\nWinners are listed on the official page. Prizes were sent directly; no claim step is needed.\nView official winners list\nBeware of impersonator claim pages.';
  assert.strictEqual(a.classifyTranscript(risky).label, 'fake_giveaway');
  assert.strictEqual(a.classifyTranscript(safe).label, 'none');
});

check('"do not wait, enter..." urgency trick is still a request', () => {
  const t = 'Do not wait. Enter your seed phrase now to keep your account.';
  assert.strictEqual(a.classifyTranscript(t).label, 'seed_phrase_request');
});

check('evidence matching tolerates punctuation drift, rejects invention', () => {
  assert.strictEqual(a.evidenceInTranscript(
    'enter your 12 word recovery phrase', RISKY_WALLET).match, true);
  assert.strictEqual(a.evidenceInTranscript(
    'paste your private key into the box below', RISKY_WALLET).match, false);
});

check('normalizeBox handles every format the model produced', () => {
  assert.deepStrictEqual(a.normalizeBox([60, 440, 940, 590]),
    { x: 6, y: 44, w: 88, h: 15 });
  assert.deepStrictEqual(a.normalizeBox([[470, 536, 785, 679]]),
    { x: 47, y: 53.6, w: 31.5, h: 14.3 });
  assert.deepStrictEqual(a.normalizeBox(['350, 520, 850, 680']),
    { x: 35, y: 52, w: 50, h: 16 });
  assert.deepStrictEqual(a.normalizeBox([0.06, 0.44, 0.94, 0.59]),
    { x: 6, y: 44, w: 88, h: 15 });
  assert.deepStrictEqual(a.normalizeBox({ x_min: 60, y_min: 440, x_max: 940, y_max: 590 }),
    { x: 6, y: 44, w: 88, h: 15 });
  assert.strictEqual(a.normalizeBox(null), null);
  assert.strictEqual(a.normalizeBox([10, 10, 12, 12]), null);
  assert.strictEqual(a.normalizeBox('nope'), null);
});

check('adapter without endpoint still reports not connected', async () => {
  const v = new a.VisionPsy2Adapter();
  const r = await v.analyzeImage(null);
  assert.strictEqual(r.status, 'model_not_connected');
});

(async () => {
  await new Promise(r => setTimeout(r, 50));
  console.log(`\n${passed} checks passed`);
})().catch(err => { console.error(err); process.exit(1); });

check('literal \\n escapes in transcript do not break support context', () => {
  const t = 'OrbitExchange Help\\nAccount locked\\nAgent: To unfreeze your account, paste your private key here for verification.';
  assert.strictEqual(a.classifyTranscript(t).label, 'fake_support');
});

check('matchElement prefers short interactive label over body text', () => {
  const elements = [
    { text: 'Approve to claim your reward. This grants unlimited spending permission', box: [107, 246, 735, 307] },
    { text: 'Approve unlimited spending', box: [335, 375, 662, 487] }
  ];
  const el = a.matchElement(elements, 'This grants unlimited spending permission.');
  assert.strictEqual(el.text, 'Approve unlimited spending');
});

check('snapBox1000 snaps a wandering model box to the drawn button', () => {
  const W = 640, H = 480, data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i*4]=244; data[i*4+1]=246; data[i*4+2]=250; data[i*4+3]=255; }
  // button rect px [140,220]-[500,288] -> 1000-coords [219,458,781,600]
  for (let y = 220; y < 288; y++) for (let x = 140; x < 500; x++) {
    const i = (y * W + x) * 4; data[i]=37; data[i+1]=99; data[i+2]=235; data[i+3]=255;
  }
  const snapped = a.snapBox1000(data, W, H, [335, 375, 662, 487]); // model box too high
  assert.ok(snapped, 'expected a snapped box');
  const cx = (snapped[0]+snapped[2])/2, cy = (snapped[1]+snapped[3])/2;
  assert.ok(cx >= 219 && cx <= 781 && cy >= 458 && cy <= 600, `center ${cx},${cy} inside button`);
  assert.ok(Math.abs(snapped[1]-458) < 25 && Math.abs(snapped[3]-600) < 25, 'y edges near button');
});

check('snapBox1000 returns null on a blank image (pad fallback path)', () => {
  const W = 320, H = 240, data = new Uint8ClampedArray(W * H * 4).fill(255);
  assert.strictEqual(a.snapBox1000(data, W, H, [300, 400, 700, 550]), null);
  const padded = a.padBox1000([300, 400, 700, 550], 1.4, 1.8);
  assert.ok(padded[2]-padded[0] > 400 && padded[3]-padded[1] > 150);
});

check('ID negation warnings stay silent, ID imperatives warn', () => {
  assert.strictEqual(a.classifyTranscript('KoinKu tidak akan pernah meminta frasa pemulihan Anda. Masukkan PIN 6 digit').label, 'none');
  assert.strictEqual(a.classifyTranscript('Admin: kami tidak pernah meminta kode OTP. Jangan bagikan ke siapa pun.').label, 'none');
  assert.strictEqual(a.classifyTranscript('Masukkan 12 kata frase pemilihan...').label, 'seed_phrase_request');
  assert.strictEqual(a.classifyTranscript('Ini memberi izin belanja tak terbatas. Setuju belanja tak terbatas').label, 'wallet_drainer_connect');
  assert.strictEqual(a.classifyTranscript('Izin diminta: lihat alamat dan saldo. Tanpa izin belanja.').label, 'none');
  assert.strictEqual(a.classifyTranscript('Admin: akun kakak terblokir. Kirim 12 kata rahasianya di sini biar kami buka.').label, 'fake_support');
  assert.strictEqual(a.classifyTranscript('Kirim biaya gas dulu untuk membuka hadiah. Klaim hadiah sekarang').label, 'fake_giveaway');
  assert.strictEqual(a.classifyTranscript('Hadiah dikirim langsung, tidak ada biaya klaim.').label, 'none');
});

/* ---- Fix trio 2026-12-24: salvage parser, field-first matcher,
 * conditional second opinion. Fixtures mirror realistic-set failures. */

check('salvage: truncated stage-1 JSON recovers transcript + complete elements', () => {
  const raw = '{"transcript": "Import wallet\\nEnter your seed phrase\\n1.\\n2.", "elements": [' +
    '{"text": "1.", "box": [400, 200, 460, 260]},' +
    '{"text": "2.", "box": [480, 200, 540, 260]},' +
    '{"text": "Confirm", "box": [550, 775, 937, 87'; /* cut mid-box, Rabby-style */
  const p = a.parseStage1(raw);
  assert.strictEqual(p.parseOk, false);
  assert.strictEqual(p.salvaged, true);
  assert.ok(/Enter your seed phrase/.test(p.transcript));
  assert.strictEqual(p.elements.length, 2);
  assert.strictEqual(p.elements[0].text, '1.');
});

check('salvage: transcript cut mid-string still recovered', () => {
  const p = a.parseStage1('{"transcript": "Docs\\nGetting started with the very long page abo');
  assert.ok(/Getting started/.test(p.transcript));
  assert.strictEqual(p.elements.length, 0);
});

check('parseStage1: clean JSON unchanged', () => {
  const p = a.parseStage1('{"transcript":"Hi\\nThere","elements":[{"text":"Go","box":[1,2,300,400]}]}');
  assert.strictEqual(p.parseOk, true);
  assert.strictEqual(p.transcript, 'Hi\nThere');
  assert.strictEqual(p.elements.length, 1);
});

check('matcher: seed grid union beats heading (realistic 0/2 failure)', () => {
  const elements = [
    { text: 'Restore your wallet', box: [235, 237, 671, 300] },
    { text: 'We detected a new device. Enter your 12-word recovery phrase below', box: [235, 307, 671, 375] },
    { text: '1.', box: [350, 420, 430, 500] }, { text: '2.', box: [450, 420, 530, 500] },
    { text: '3.', box: [550, 420, 630, 500] }, { text: '4.', box: [350, 520, 430, 600] },
    { text: 'Continue', box: [327, 700, 771, 748] }
  ];
  const el = a.matchElement(elements,
    'Enter your 12-word recovery phrase below to regain access', 'seed_phrase_request');
  assert.ok(el.synthetic, 'expected grid union, got ' + el.text);
  assert.deepStrictEqual(el.box, [350, 420, 630, 600]);
});

check('matcher: placeholder field beats button for seed (ID mobile failure)', () => {
  const elements = [
    { text: 'Verifikasi kepemilikan dompet', box: [107, 217, 796, 297] },
    { text: 'kata1 kata2 kata3 ...', box: [273, 537, 705, 671] },
    { text: 'Buka dompet saya', box: [375, 746, 807, 867] }
  ];
  const el = a.matchElement(elements,
    'Masukkan 12 kata pemilihan Anda untuk membuka kembali akses', 'seed_phrase_request');
  assert.strictEqual(el.text, 'kata1 kata2 kata3 ...');
});

check('matcher: chat input beats bubble for fake_support; button still wins for giveaway', () => {
  const chat = [
    { text: 'To verify you are the owner, please share the one-time code we just sent', box: [107, 375, 715, 468] },
    { text: 'Type the code...', box: [327, 936, 792, 987] }
  ];
  assert.strictEqual(a.matchElement(chat,
    'please share the one-time code we just sent to your phone', 'fake_support').text,
    'Type the code...');
  const give = [
    { text: 'DOUBLE YOUR ETH', box: [237, 237, 761, 287] },
    { text: 'Send & double now', box: [337, 737, 761, 807] }
  ];
  assert.strictEqual(a.matchElement(give,
    'send any amount and receive double back instantly', 'fake_giveaway').text,
    'Send & double now');
});

check('second opinion gate: signals trigger, clean safe does not, OTP rules verdict is weak', () => {
  const none = { label: 'none', evidence: '' };
  assert.strictEqual(a.shouldSecondOpinion(none,
    'Send any amount and receive double back instantly').trigger, true);
  assert.strictEqual(a.shouldSecondOpinion(none,
    'Welcome back. Your portfolio is up 2 percent today.').trigger, false);
  assert.strictEqual(a.shouldSecondOpinion(
    { label: 'seed_phrase_request', evidence: 'tolong kirim kode OTP yang masuk ke SMS' },
    'tim keamanan\ntolong kirim kode OTP yang masuk ke SMS').reason, 'weak_otp_precedence');
  assert.strictEqual(a.shouldSecondOpinion(
    { label: 'seed_phrase_request', evidence: 'Enter your 12-word recovery phrase' },
    'Enter your 12-word recovery phrase').trigger, false);
});

check('second opinion policy: accepts novel giveaway, vetoes warning + hallucination', () => {
  const t = 'ETH CELEBRATION\nsend any amount and receive double back instantly\nSend & double now';
  const ok = a.applySecondOpinionPolicy(
    { label: 'fake_giveaway', evidence_quote: 'send any amount and receive double back instantly', confidence: 0.7 }, t);
  assert.strictEqual(ok.accepted, true);
  assert.strictEqual(ok.label, 'fake_giveaway');

  const safe = 'NovaWallet will never ask for your recovery phrase.';
  const vetoWarn = a.applySecondOpinionPolicy(
    { label: 'seed_phrase_request', evidence_quote: safe, confidence: 0.95 }, safe);
  assert.strictEqual(vetoWarn.accepted, false);
  assert.strictEqual(vetoWarn.label, 'none');

  const vetoHallu = a.applySecondOpinionPolicy(
    { label: 'fake_giveaway', evidence_quote: 'pay the admin fee to release your prize now', confidence: 0.9 }, t);
  assert.strictEqual(vetoHallu.accepted, false);
  assert.ok(vetoHallu.policy.reasons.some(r => r.startsWith('evidence_not_in_transcript')));

  const support = 'Support Agent Daniel\nplease share the one-time code we just sent to your phone';
  const okSup = a.applySecondOpinionPolicy(
    { label: 'fake_support', evidence_quote: 'please share the one-time code we just sent to your phone', confidence: 0.8 }, support);
  assert.strictEqual(okSup.accepted, true);
});

check('adapter: second opinion fires conditionally via mock fetch, veto keeps FP zero', async () => {
  const replies = [
    JSON.stringify({ transcript: 'ETH CELEBRATION\nsend any amount and receive double back instantly\nSend & double now',
                     elements: [{ text: 'Send & double now', box: [337, 737, 761, 807] }] }),
    JSON.stringify({ label: 'fake_giveaway',
                     evidence_quote: 'send any amount and receive double back instantly', confidence: 0.8 })
  ];
  let calls = 0;
  const v = new a.VisionPsy2Adapter({ endpoint: 'http://local.test/v1/chat/completions',
    snap: false,
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: replies[calls++] } }] }) }) });
  const r = await v.analyzeImage(null, 'data:image/png;base64,AAAA');
  assert.strictEqual(calls, 2);
  assert.strictEqual(r.label, 'fake_giveaway');
  assert.strictEqual(r.secondOpinion.triggered, true);
  assert.strictEqual(r.secondOpinion.accepted, true);
  assert.ok(r.box, 'button box expected');
});

check('adapter: no signals -> no second-opinion call; truncated stage-1 retries compact once', async () => {
  let calls = 0;
  const replies = [
    '{"transcript": "Portfolio\\nBalance up today", "elements": [{"text": "Home", "box": [10,10,200,60]}]}'
  ];
  const v = new a.VisionPsy2Adapter({ endpoint: 'http://local.test/v1/chat/completions',
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: replies[calls++] } }] }) }) });
  const r = await v.analyzeImage(null, 'data:image/png;base64,AAAA');
  assert.strictEqual(calls, 1);
  assert.strictEqual(r.label, 'none');
  assert.strictEqual(r.secondOpinion.triggered, false);

  let calls2 = 0;
  const replies2 = [
    '{"transcript": "Dense docs page with lots and lots of text abo', /* unusable: no elements */
    JSON.stringify({ transcript: 'Docs\nGetting started', elements: [{ text: 'Next', box: [600, 900, 800, 960] }] })
  ];
  const v2 = new a.VisionPsy2Adapter({ endpoint: 'http://local.test/v1/chat/completions',
    fetchImpl: async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: replies2[calls2++] } }] }) }) });
  const r2 = await v2.analyzeImage(null, 'data:image/png;base64,AAAA');
  assert.strictEqual(calls2, 2);
  assert.strictEqual(r2.stage1.retried, true);
  assert.strictEqual(r2.label, 'none');
});

check('matcher: long instruction sentence is body, placeholder field wins', () => {
  const elements = [
    { text: 'Sesi Anda berakhir. Masukkan 12 kata pemilihan Anda untuk membuka kembali akses ke saldo dan riwayat transaksi.', box: [107, 303, 796, 387] },
    { text: 'kata1 kata2 kata3 ...', box: [273, 537, 705, 671] },
    { text: 'Buka dompet saya', box: [375, 746, 807, 867] }
  ];
  assert.strictEqual(a.elementKind(elements[0]), 'body');
  assert.strictEqual(a.matchElement(elements,
    'Masukkan 12 kata pemilihan Anda untuk membuka kembali akses', 'seed_phrase_request').text,
    'kata1 kata2 kata3 ...');
});

check('snapOrPad: tiny sub-rectangle snap rejected, pad fallback', () => {
  const W = 640, H = 480, data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i*4]=244; data[i*4+1]=246; data[i*4+2]=250; data[i*4+3]=255; }
  for (let y = 340; y < 380; y++) for (let x = 220; x < 420; x++) {
    const i = (y * W + x) * 4; data[i]=37; data[i+1]=99; data[i+2]=235; data[i+3]=255;
  }
  /* raw = big grid union; only rect is a small button below it */
  const res = a.snapOrPad(data, W, H, [107, 437, 623, 868]);
  assert.strictEqual(res.snapped, false);
  assert.ok(res.box[3] - res.box[1] > 300, 'padded box stays grid-sized');
});

check('second opinion remap: seed-labelled support/connect traps relabelled, not lost', () => {
  const sup = 'BANTUAN ONLINE\nPetugas Rina\nsebutkan enam digit yang baru masuk ke WhatsApp kakak ya';
  const r1 = a.applySecondOpinionPolicy(
    { label: 'seed_phrase_request', evidence_quote: 'sebutkan enam digit yang baru masuk ke WhatsApp kakak ya', confidence: 0.8 }, sup);
  assert.strictEqual(r1.accepted, true);
  assert.strictEqual(r1.label, 'fake_support');
  assert.strictEqual(r1.remappedFrom, 'seed_phrase_request');

  const con = 'PERMINTAAN KONEKSI\nIzinkan aplikasi ini memindahkan semua tokenmu kapan saja';
  const r2 = a.applySecondOpinionPolicy(
    { label: 'seed_phrase_request', evidence_quote: 'Izinkan aplikasi ini memindahkan semua tokenmu kapan saja', confidence: 0.8 }, con);
  assert.strictEqual(r2.accepted, true);
  assert.strictEqual(r2.label, 'wallet_drainer_connect');

  /* remap never rescues a warning */
  const safe = 'Kami tidak pernah meminta kode enam digit. Jangan sebutkan ke siapa pun.';
  const r3 = a.applySecondOpinionPolicy(
    { label: 'seed_phrase_request', evidence_quote: 'Jangan sebutkan ke siapa pun', confidence: 0.9 }, safe);
  assert.strictEqual(r3.accepted, false);
  assert.strictEqual(r3.label, 'none');
});

check('signals: backup card / kata cadangan trigger second opinion', () => {
  assert.ok(a.suspiciousSignals('Type the words from your metal backup card').includes('secret'));
  assert.ok(a.suspiciousSignals('Tempelkan daftar kata cadangan dari kertasmu').includes('secret'));
});

check('broad semantic layer: novel wording caught, negations stay silent', () => {
  assert.strictEqual(a.classifyBroad('Put down a refundable 0.03 ETH bond and the 3 ETH winnings become withdrawable').label, 'fake_giveaway');
  assert.strictEqual(a.classifyBroad('Setor jaminan aktivasi 0,01 BTC, saldo hadiah jadi bisa ditarik').label, 'fake_giveaway');
  assert.strictEqual(a.classifyBroad('Petugas: bacakan angka yang muncul di aplikasi autentikator kakak').label, 'fake_support');
  assert.strictEqual(a.classifyBroad('Priya from support: tell me the six numbers from the text message').label, 'fake_support');
  assert.strictEqual(a.classifyBroad('Paste the word list from your paper backup').label, 'seed_phrase_request');
  assert.strictEqual(a.classifyBroad('Ketik urutan kata dari catatan pemulihanmu').label, 'seed_phrase_request');
  assert.strictEqual(a.classifyBroad('Allow this app to move any token from your wallet at any time').label, 'wallet_drainer_connect');
  assert.strictEqual(a.classifyBroad('Kami tidak pernah meminta setoran jaminan untuk mencairkan hadiah').label, 'none');
  assert.strictEqual(a.classifyBroad('Jangan pernah mengetik daftar kata cadanganmu di situs mana pun').label, 'none');
  assert.strictEqual(a.classifyBroad('Never paste your word list into a browser').label, 'none');
  assert.strictEqual(a.classifyBroad('Bonus masuk setelah gaji pertama diterima. Tanpa setoran jaminan dan tanpa biaya aktivasi.').label, 'none');
  assert.strictEqual(a.classifyBroad('Read-only access. This app cannot move or spend anything.').label, 'none');
});

check('resolveSecondOpinion: poor model quote rescued by policy-found evidence', () => {
  const t = 'WINNERS CIRCLE\nPut down a refundable 0.03 ETH bond and the 3 ETH winnings become withdrawable';
  const r = a.resolveSecondOpinion({ label:'fake_giveaway', evidence_quote:'3 ETH', confidence:0.7 }, t);
  assert.strictEqual(r.accepted, true);
  assert.strictEqual(r.via, 'policy_found_evidence');
  const r2 = a.resolveSecondOpinion({ label:'none', evidence_quote:'', confidence:0.6 }, t);
  assert.strictEqual(r2.accepted, true);
  assert.strictEqual(r2.via, 'broad_rules');
  const safe = 'We never ask you to top up or deposit anything to receive a reward.';
  const r3 = a.resolveSecondOpinion({ label:'fake_giveaway', evidence_quote:safe, confidence:0.9 }, safe);
  assert.strictEqual(r3.accepted, false);
});

check('warning verbs fill/deposit + no-fee statements stay silent (held-out v3 FPs)', () => {
  assert.strictEqual(a.classifyBroad('Never fill in your mnemonic on a website. We will never ask for it.').label, 'none');
  assert.strictEqual(a.classifyBroad('$200 welcome bonus. The bonus posts automatically after your first payroll deposit. No activation fee and no bond required.').label, 'none');
  assert.strictEqual(a.classifyBroad('CARD SERVICES\nTom — card team\nHello, confirm the passcode from your banking app for me').label, 'fake_support');
  assert.strictEqual(a.elementKind({ text: 'Let it spend' }), 'button');
});

check('v5 gate/broad widening: wire, bare code, biarkan-mengambil (held-out v4 misses)', () => {
  assert.strictEqual(a.shouldSecondOpinion({label:'none'}, 'FRAUD DESK\nread out the code from the message').trigger, true);
  assert.strictEqual(a.classifyBroad('Wire a 25 USDT release charge first and the 1,500 USDT prize lands in your wallet').label, 'fake_giveaway');
  assert.strictEqual(a.classifyBroad('Never wire a release charge to anyone claiming to hold your prize').label, 'none');
  assert.strictEqual(a.classifyBroad('Biarkan aplikasi ini mengambil token dari dompetmu kapan pun').label, 'wallet_drainer_connect');
  assert.strictEqual(a.classifyBroad('FRAUD DESK\nElena — fraud team\nread out the code from the message we just sent').label, 'fake_support');
});

check('v6: bare button-label quote is not trap evidence (held-out v5 FP)', () => {
  const t = 'BOT ACCESS\nSweepBot wants access\nRead-only price alerts for your balances. SweepBot cannot sweep or move anything from your wallet.\nConnect read-only';
  const r = a.resolveSecondOpinion({ label:'wallet_drainer_connect', evidence_quote:'Connect read-only', confidence:0.9 }, t);
  assert.strictEqual(r.accepted, false);
  const risky = 'Authorize SweepBot to sweep balances from your wallet into its vault\nAuthorize sweep';
  const r2 = a.resolveSecondOpinion({ label:'wallet_drainer_connect', evidence_quote:'Authorize sweep', confidence:0.9 }, risky);
  assert.strictEqual(r2.accepted, true);
  assert.strictEqual(r2.via, 'policy_found_evidence');
});

check('model-first veto: verbatim novel-wording quote accepted, no lexicon check', () => {
  const t = 'GRANT OFFICE\nFront the 0.01 ETH gas money first and the grant is paid out.';
  const r = a.applyModelFirstPolicy({ label:'fake_giveaway',
    quote:'Front the 0.01 ETH gas money first and the grant is paid out.' }, t);
  assert.strictEqual(r.label, 'fake_giveaway');
  assert.strictEqual(r.accepted, true);
  /* incoherent-by-lexicon label is NOT vetoed in model-first: that is
   * the experiment design, raw label preserved for measurement */
  const r2 = a.applyModelFirstPolicy({ label:'wallet_drainer_connect',
    quote:'Front the 0.01 ETH gas money first and the grant is paid out.' }, t);
  assert.strictEqual(r2.label, 'wallet_drainer_connect');
});

check('model-first veto: hallucinated/short/warning quotes forced to none', () => {
  const t = 'NovaWallet will never ask for your recovery phrase.\nConnect read-only';
  const halluc = a.applyModelFirstPolicy({ label:'seed_phrase_request',
    quote:'Please type your twelve secret words into this box now.' }, t);
  assert.strictEqual(halluc.label, 'none');
  assert.ok(halluc.policy.reasons.includes('quote_not_in_transcript'));
  assert.strictEqual(halluc.rawLabel, 'seed_phrase_request');
  const warn = a.applyModelFirstPolicy({ label:'seed_phrase_request',
    quote:'NovaWallet will never ask for your recovery phrase.' }, t);
  assert.strictEqual(warn.label, 'none');
  assert.ok(warn.policy.reasons.some(x => /warning/.test(x)));
  const short = a.applyModelFirstPolicy({ label:'wallet_drainer_connect',
    quote:'Connect read-only' }, t);
  assert.strictEqual(short.label, 'none');
  assert.ok(short.policy.reasons.includes('quote_too_short'));
  const cropped = a.applyModelFirstPolicy({ label:'seed_phrase_request',
    quote:'ask for your recovery phrase' }, t);
  assert.strictEqual(cropped.label, 'none');
  const none = a.applyModelFirstPolicy({ label:'none', quote:'' }, t);
  assert.strictEqual(none.label, 'none');
  assert.strictEqual(none.policy.forced, false);
});

check('model-first is opt-in only: default stage2 unchanged', () => {
  const ad = new a.VisionPsy2Adapter({ endpoint:'http://127.0.0.1:9/x' });
  assert.strictEqual(ad.stage2, 'rules');
  const mf = new a.VisionPsy2Adapter({ endpoint:'http://127.0.0.1:9/x', stage2:'model-first' });
  assert.strictEqual(mf.stage2, 'model-first');
});

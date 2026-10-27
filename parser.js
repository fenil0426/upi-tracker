'use strict';
/* Statement parsing: CSV + PDF -> normalised transactions.
   Everything runs in the browser; nothing is uploaded anywhere. */
(function (global) {

  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const MONTH_WORD = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i;
  const pad = (n) => String(n).padStart(2, '0');

  /* ---------------- dates ---------------- */

  const DATE_BODIES = [
    { kind: 'ymd', src: '(\\d{4})[\\/\\-.](\\d{1,2})[\\/\\-.](\\d{1,2})(?!\\d)' },
    { kind: 'num', src: '(\\d{1,2})[\\/\\-.](\\d{1,2})[\\/\\-.](\\d{4}|\\d{2})(?!\\d)' },
    { kind: 'dMy', src: '(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-\\/.]+([A-Za-z]{3,9})\\.?[\\s\\-\\/.,]+(\\d{4}|\\d{2})(?!\\d)' },
    { kind: 'Mdy', src: '([A-Za-z]{3,9})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)' },
  ];
  const DATE_RES = DATE_BODIES.map((b) => ({
    kind: b.kind,
    loose: new RegExp('(?<![\\d/])' + b.src),
    lead: new RegExp('^\\s*(?:\\d{1,4}\\s+)?' + b.src),
  }));

  /** Find a date in `s`. anchored=true: must be at the start (optionally after a serial number). */
  function matchDate(s, anchored) {
    s = String(s == null ? '' : s);
    for (const d of DATE_RES) {
      const m = s.match(anchored ? d.lead : d.loose);
      if (!m) continue;
      const g = m.slice(-3);
      if ((d.kind === 'dMy' && !MONTH_WORD.test(g[1])) || (d.kind === 'Mdy' && !MONTH_WORD.test(g[0]))) continue;
      return { kind: d.kind, g, end: m.index + m[0].length, raw: m[0].trim() };
    }
    return null;
  }

  /** Decide whether numeric dates in a file are day-first (Indian default) or month-first. */
  function detectOrder(matches) {
    let dmy = false, mdy = false;
    for (const m of matches) {
      if (!m || m.kind !== 'num') continue;
      if (+m.g[0] > 12) dmy = true;
      if (+m.g[1] > 12) mdy = true;
    }
    return mdy && !dmy ? 'mdy' : 'dmy';
  }

  function resolveDate(m, order) {
    if (!m) return null;
    let y, mo, d;
    const g = m.g;
    if (m.kind === 'ymd') { y = +g[0]; mo = +g[1]; d = +g[2]; }
    else if (m.kind === 'num') {
      y = +g[2]; if (y < 100) y += 2000;
      if (order === 'mdy') { mo = +g[0]; d = +g[1]; } else { d = +g[0]; mo = +g[1]; }
    }
    else if (m.kind === 'dMy') { d = +g[0]; mo = MONTHS[g[1].slice(0, 3).toLowerCase()] + 1; y = +g[2]; if (y < 100) y += 2000; }
    else { mo = MONTHS[g[0].slice(0, 3).toLowerCase()] + 1; d = +g[1]; y = +g[2]; }
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
    const dt = new Date(y, mo - 1, d);
    if (dt.getMonth() !== mo - 1) return null;
    const now = new Date();
    if (y < 1995 || y > now.getFullYear() + 1) return null;
    return y + '-' + pad(mo) + '-' + pad(d);
  }

  /** First clock time in `s`, returned as 24h "HH:MM", or ''. */
  function findTime(s) {
    const m = String(s || '').match(/(?<![\d:])(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?/i);
    if (!m) return '';
    let h = +m[1];
    const mi = +m[2];
    if (mi > 59 || h > 23) return '';
    if (m[3]) {
      const pm = m[3].toLowerCase() === 'pm';
      if (h < 1 || h > 12) return '';
      if (pm && h < 12) h += 12;
      if (!pm && h === 12) h = 0;
    }
    return pad(h) + ':' + pad(mi);
  }

  /* ---------------- money ---------------- */

  function parseMoney(s) {
    if (s == null) return null;
    let t = String(s).trim().replace(/[−–]/g, '-');
    if (!t) return null;
    let dir = null;
    const dc = t.match(/^(.*?)\s*(dr|cr)\.?$/i);
    if (dc) { dir = dc[2].toLowerCase() === 'dr' ? 'debit' : 'credit'; t = dc[1]; }
    const neg = /^\(.*\)$/.test(t) || /(^|\s|rs\.?|₹|inr)-\s*\d/i.test(t) || /\d\s*-$/.test(t);
    const pos = /(^|\s|rs\.?|₹|inr)\+\s*\d/i.test(t);
    t = t.replace(/₹|rs\.?|inr/ig, '').replace(/[,\s()+\-]/g, '');
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    return { val: parseFloat(t), neg, pos, dir };
  }

  /** Last-resort direction guess from the narration text: 'debit', 'credit' or null. */
  function guessType(text) {
    // The EARLIEST direction phrase wins. Google Pay "Received from X" rows also contain a later
    // "Paid to Bank of India 0036" line (the account that got the money), which must not flip them.
    const re = /(?:^|[^A-Za-z])(paid to|paid by|sent to|payment to|received from|debited|credited|debit|credit|dr|cr|withdrawal|withdrawn|purchase|refund|reversal|cashback|deposit|salary|interest)(?![A-Za-z])/i;
    const m = String(text || '').match(re);
    if (!m) return null;
    return /^(received from|credited|credit|cr|refund|reversal|cashback|deposit|salary|interest)$/i.test(m[1]) ? 'credit' : 'debit';
  }

  const MONEY_DECIMAL = /^[+\-−–]?\s*(?:₹|rs\.?|inr)?\s*[+\-−–(]?\s*\d[\d,]*\.\d{1,2}\)?\s*(?:dr|cr)?\.?$/i;
  const MONEY_CURRENCY = /^[+\-−–]?\s*(?:₹|rs\.?|inr)\s*[+\-−–(]?\s*\d[\d,]*(?:\.\d{1,2})?\)?\s*(?:dr|cr)?\.?$/i;

  /** Direction stated outright in the row: a lone "Credited"/"Debit"/"Cr"/"Dr" cell, or the words credited/debited. */
  function explicitType(cells, text) {
    let cr = false, dr = false;
    for (const c of cells) {
      const s = String(c).trim().toLowerCase().replace(/[.:]/g, '');
      if (/^(cr|credit|credited|received|money received)$/.test(s)) cr = true;
      else if (/^(dr|debit|debited|paid|money sent)$/.test(s)) dr = true;
    }
    const t = String(text || '');
    if (/\bcredited\b/i.test(t)) cr = true;
    if (/\bdebited\b/i.test(t)) dr = true;
    if (cr && !dr) return 'credit';
    if (dr && !cr) return 'debit';
    return null;
  }
  const isMoneyCell = (s) => { s = String(s).trim(); return MONEY_DECIMAL.test(s) || MONEY_CURRENCY.test(s); };

  /* ---------------- narration -> payee / ref / vpa ---------------- */

  const STOP = new Set(['UPI', 'DR', 'CR', 'P2A', 'P2M', 'P2P', 'P2PM', 'PAYMENT', 'UPI PAYMENT', 'UPIAR', 'IN', 'OUT', 'NA', 'N/A',
    'TRANSFER', 'DEBIT', 'CREDIT', 'COLLECT', 'MANDATE', 'REQUEST', 'SENT', 'RECEIVED', 'PAY', 'REF', 'NO', 'TO', 'FROM',
    'MOBILE BANKING', 'MB', 'UPIOUT', 'UPIIN', 'TRF', 'PAID', 'REVERSAL']);
  const HANDLES = new Set(['ybl', 'ibl', 'axl', 'apl', 'upi', 'sbi', 'icici', 'hdfcbank', 'axisbank', 'kotak', 'pnb', 'boi',
    'cnrb', 'fbl', 'yesbank', 'idfcbank', 'indus', 'airtel', 'jio', 'freecharge', 'ikwik', 'rbl', 'federal', 'aubank', 'paytm',
    'yapl', 'abfspay', 'ubi', 'psb', 'idbi', 'hsbc', 'jupiteraxis', 'slice', 'timecosmos', 'gpay', 'phonepe']);
  const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/i;

  function isNameSegment(seg) {
    const s = seg.trim();
    if (!/[A-Za-z].*[A-Za-z]/.test(s)) return false;
    if (s.includes('@') || /^\d+$/.test(s)) return false;
    if (STOP.has(s.toUpperCase())) return false;
    if (/^(ok[a-z]+|pt[a-z]+)$/i.test(s) || HANDLES.has(s.toLowerCase())) return false;
    if (IFSC.test(s)) return false;
    if (/^payment (from|to|via|using)\b/i.test(s) || /^(paid|sent) (via|using|from)\b/i.test(s)) return false;
    if (/\bbank\b/i.test(s)) return false;
    if (/\d{5,}/.test(s) && !/\s/.test(s)) return false; // reference-like token
    if (/^(upi|imps|neft|rtgs)\b/i.test(s) && !/\s/.test(s)) return false;
    return true;
  }

  function cleanName(s) {
    return s.replace(/\s+/g, ' ').replace(/^[\s\-:/]+|[\s\-:/]+$/g, '').trim();
  }

  function parseNarration(desc) {
    const d = String(desc || '').replace(/\s+/g, ' ').trim();
    const out = { payee: '', vpa: '', ref: '', mode: 'Other', kind: '' };
    out.mode = /\bUPI\b|[a-z0-9._]{2,}@[a-z]{2,}/i.test(d) ? 'UPI' : 'Other';
    const ref = d.match(/(?<!\d)\d{12}(?!\d)/);
    if (ref) out.ref = ref[0];
    const vpa = d.match(/[a-z0-9._]{2,}@[a-z0-9]{2,}/i);
    if (vpa) out.vpa = vpa[0].toLowerCase();
    if (/\bP2M\b/i.test(d)) out.kind = 'merchant';
    else if (/\bP2[AP]\b/i.test(d)) out.kind = 'person';

    let payee = '';
    // Moving money between your own accounts (Google Pay: "Self transfer to Bank of India 0036")
    const self = d.match(/^self transfer (?:to|from)\s*(.*?)(?:\s+(?:upi|utr|ref|txn|transaction)\b.*)?$/i);
    if (self) { out.kind = 'self'; payee = 'Self transfer' + (self[1] ? ' · ' + cleanName(self[1]) : ''); }
    // App-export style: "Paid to NAME", "Received from NAME"
    const lead = /^(?:paid to|sent to|payment to|received from|money (?:sent|received) (?:to|from)|transfer (?:to|from)|paid)(?:\s|$)/i.test(d);
    const app = payee ? null : d.match(/^(?:paid to|sent to|payment to|received from|money (?:sent|received) (?:to|from)|transfer (?:to|from)|paid)\s+(.+?)(?:\s+(?:debit|credit|ref|upi|utr|txn|transaction)\b.*)?$/i);
    if (app) {
      const cand = cleanName(app[1].replace(/\s*(?:debit|credit)\s*$/i, ''));
      if (cand && !/^\d+$/.test(cand) && !STOP.has(cand.toUpperCase())) payee = cand;
    }
    if (!payee && lead) payee = 'Unknown (no name on statement)';
    if (!payee) {
      let segs = null;
      if (d.includes('/')) segs = d.split(/\//);
      else if (/^upi\b/i.test(d) && d.includes('-')) segs = d.split(/-/);
      else if (d.includes('|')) segs = d.split(/\|/);
      if (segs) {
        const hit = segs.find(isNameSegment);
        if (hit) payee = cleanName(hit);
      }
    }
    if (!payee && out.vpa) payee = out.vpa.split('@')[0];
    if (!payee) {
      payee = cleanName(d.replace(/(?<![A-Za-z])\d{6,}(?![A-Za-z])/g, '').replace(/\b(UPI|IMPS|NEFT|RTGS|POS|ACH|NACH|DR|CR)\b/gi, ' ')).slice(0, 48);
    }
    out.payee = payee;
    return out;
  }

  const toTitle = (s) => (/[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()));
  const payeeKeyOf = (payee, vpa) => {
    const k = String(payee || vpa || 'unknown').toUpperCase().replace(/[^A-Z0-9@. ]/g, ' ').replace(/\s+/g, ' ').trim();
    return k || 'UNKNOWN';
  };

  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /** raws: [{date:'YYYY-MM-DD', time, desc, amount, type, ref?}] -> full transaction objects. */
  function buildTxns(raws, source) {
    const seen = {};
    return raws.map((r) => {
      const n = parseNarration(r.desc);
      const ref = n.ref || String(r.ref || '').replace(/\s+/g, '');
      const norm = String(r.desc || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const key = (ref ? 'R' + ref : 'D' + norm.slice(0, 60)) + '|' + r.date + '|' + r.amount.toFixed(2);
      seen[key] = (seen[key] || 0) + 1;
      const payee = toTitle(n.payee || '');
      return {
        id: hashStr(key + '#' + seen[key]),
        date: r.date,
        time: r.time || '',
        desc: String(r.desc || '').replace(/\s+/g, ' ').trim(),
        payee: payee || 'Unknown',
        payeeKey: payeeKeyOf(n.payee, n.vpa),
        vpa: n.vpa,
        ref,
        amount: Math.round(r.amount * 100) / 100,
        type: r.type,
        mode: n.mode,
        kind: n.kind,
        source: source || '',
      };
    });
  }

  /* ---------------- CSV ---------------- */

  function parseCSVText(text) {
    text = String(text).replace(/^﻿/, '');
    const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 15);
    const delims = [',', ';', '\t', '|'];
    let delim = ',', best = -1;
    for (const dl of delims) {
      const c = lines.reduce((a, l) => a + l.split(dl).length - 1, 0);
      if (c > best) { best = c; delim = dl; }
    }
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = '';
        rows.push(row); row = [];
      } else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
  }

  const ROLE_TESTS = [
    ['balance', /balance|closing bal/i],
    ['status', /^(txn |transaction )?status$/i],
    ['time', /^(txn |transaction )?time$/i],
    ['drcr', /^(dr\s*\/\s*cr|cr\s*\/\s*dr|debit\s*\/\s*credit|credit\s*\/\s*debit|type|txn type|transaction type|indicator|dr\/cr indicator)$/i],
    ['date', /\bdate\b|^dt$|\btran dt\b|\btxn dt\b/i],
    ['debit', /debit|withdraw|paid out|^dr\b|\(dr\)|amount dr/i],
    ['credit', /credit|deposit|paid in|received|^cr\b|\(cr\)|amount cr/i],
    ['ref', /ref|chq|cheque|utr|transaction id|txn id|instrument/i],
    ['amount', /^(transaction |txn )?amount(\s*\(.*\))?(\s*in\s*(inr|rs\.?|₹))?$|^amt$/i],
    ['desc', /narration|description|particulars|details|remarks|payee|merchant|to\/from|beneficiary/i],
  ];

  function classifyHeader(cells) {
    const map = { desc: [] };
    const dateCands = [];
    cells.forEach((c, i) => {
      const s = c.trim();
      if (!s) return;
      for (const [role, re] of ROLE_TESTS) {
        if (!re.test(s)) continue;
        if (role === 'desc') map.desc.push(i);
        else if (role === 'date') dateCands.push({ i, score: (/transaction|txn|tran\b|posting|booking/i.test(s) ? 2 : 0) - (/value/i.test(s) ? 1 : 0) });
        else if (map[role] === undefined) map[role] = i;
        break;
      }
    });
    if (dateCands.length) { dateCands.sort((a, b) => b.score - a.score); map.date = dateCands[0].i; }
    return map;
  }

  function autoDetectCSV(rows) {
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const map = classifyHeader(rows[i]);
      const hasAmt = map.debit !== undefined || map.credit !== undefined || map.amount !== undefined;
      if (map.date !== undefined && hasAmt && (map.desc.length || map.ref !== undefined)) return { headerIdx: i, map };
    }
    return null;
  }

  function csvToRaws(rows, headerIdx, map) {
    const stats = { skippedNoDate: 0, skippedNoAmount: 0, skippedFailed: 0, warnings: [] };
    const raws = [];
    const cell = (r, i) => (i === undefined || i < 0 ? '' : (r[i] || ''));
    // Some exports use signed amounts (negative = paid, positive = received)
    const signed = map.amount !== undefined && rows.slice(headerIdx + 1).some((r) => { const a = parseMoney(cell(r, map.amount)); return a && a.neg; });
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      if (/^(opening|closing|total|brought forward|carried forward)/i.test((r[0] || '').trim()) && !matchDate(r[map.date])) continue;
      const status = cell(r, map.status);
      let amount = null, type = null;
      const deb = parseMoney(cell(r, map.debit));
      const cre = parseMoney(cell(r, map.credit));
      const amt = parseMoney(cell(r, map.amount));
      const desc = map.desc.map((j) => cell(r, j)).filter(Boolean).join(' ');
      if (map.debit !== undefined || map.credit !== undefined) {
        if (deb && deb.val > 0) { amount = deb.val; type = 'debit'; }
        else if (cre && cre.val > 0) { amount = cre.val; type = 'credit'; }
        else if (amt && amt.val > 0) { amount = amt.val; type = amt.dir || (amt.neg ? 'debit' : null); }
      } else if (amt && amt.val > 0) {
        amount = amt.val;
        const dc = String(cell(r, map.drcr));
        if (/^(d|dr|debit|withdraw|paid|sent|out)/i.test(dc)) type = 'debit';
        else if (/^(c|cr|credit|deposit|received|in)/i.test(dc)) type = 'credit';
        else type = amt.dir || (amt.neg ? 'debit' : (signed ? 'credit' : null));
      }
      const dm = matchDate(cell(r, map.date), false);
      if (amount === null) { if (dm && !/balance/i.test(desc)) stats.skippedNoAmount++; continue; }
      if (!dm) { stats.skippedNoDate++; continue; }
      if (/fail|declin|reject|revers|cancel|pending/i.test(status)) { stats.skippedFailed++; continue; }
      const said = explicitType(r, desc);
      if (said) type = said;
      if (!type) type = guessType(desc) || 'debit';
      const time = findTime(cell(r, map.time)) || findTime(cell(r, map.date).slice(dm.end));
      raws.push({ dateMatch: dm, time, desc, amount, type, ref: cell(r, map.ref) });
    }
    return { raws, stats };
  }

  function finishRaws(raws, stats, source) {
    const order = detectOrder(raws.map((r) => r.dateMatch));
    const ok = [];
    for (const r of raws) {
      const iso = resolveDate(r.dateMatch, order);
      if (!iso) { stats.skippedNoDate++; continue; }
      ok.push({ date: iso, time: r.time, desc: r.desc, amount: r.amount, type: r.type, ref: r.ref });
    }
    return { kind: 'ok', txns: buildTxns(ok, source), stats, dateOrder: order };
  }

  /* ---------------- PDF ---------------- */

  const DATE_RANGE = /^\s*\d{1,2}[\s\/\-.][A-Za-z0-9]+[\s,\/\-.]+\d{2,4}\s*(?:-|–|to)\s*\d{1,2}[\s\/\-.][A-Za-z0-9]+[\s,\/\-.]+\d{2,4}/i;
  const NOISE = /^(transaction statement|date\s*&\s*time|\d{10},\s|note:\s*this statement|received\.\s*any payments|page\s+\d+|statement of|opening balance|closing balance|total\b|brought forward|carried forward|b\/f|c\/f|generated (on|by)|this is a computer|registered office|.*customer care|.*toll free|.*end of statement|.*\*+ ?end)/i;
  const SKIP_DESC = /opening balance|closing balance|brought forward|carried forward|\bb\/f\b|\bc\/f\b/i;

  const HEAD_RE = /(withdrawals?(?:\s*amt\.?)?|debits?(?:\s*amt\.?)?|paid\s*out|dr\.?\s*amount|deposits?(?:\s*amt\.?)?|credits?(?:\s*amt\.?)?|paid\s*in|cr\.?\s*amount|(?:closing\s*)?balance)/gi;

  /** pdf.js sometimes fuses neighbouring header words into one item; split them by estimated position. */
  function virtualHeaderCells(cells) {
    const out = [];
    for (const c of cells) {
      const parts = Array.from(c.str.matchAll(HEAD_RE));
      if (parts.length < 2) { out.push(c); continue; }
      const total = c.str.length;
      for (const m of parts) out.push({ str: m[0], x: c.x + (c.w * m.index) / total, w: (c.w * m[0].length) / total });
    }
    return out;
  }

  /** Likewise split fused numeric cells such as "250.00 10,750.00". */
  function explodeMoney(cell) {
    const toks = cell.str.trim().split(/\s+/);
    if (toks.length < 2 || !toks.every((t) => MONEY_DECIMAL.test(t))) return [cell];
    const total = cell.str.length;
    let pos = 0;
    return toks.map((t) => {
      const idx = cell.str.indexOf(t, pos);
      pos = idx + t.length;
      return { str: t, x: cell.x + (cell.w * idx) / total, w: (cell.w * t.length) / total, y: cell.y, h: cell.h };
    });
  }

  function detectPdfHeader(row) {
    if (matchDate(row.text, true)) return null;
    const cells = virtualHeaderCells(row.cells);
    const find = (re) => cells.find((c) => c.str.length <= 28 && re.test(c.str));
    const deb = find(/withdraw|debit|paid\s*out|^dr\.?\s*amount/i);
    const cre = find(/deposit|credit|paid\s*in|^cr\.?\s*amount/i);
    if (!deb || !cre || deb === cre) return null;
    const bal = find(/balance/i);
    return { debit: deb, credit: cre, balance: bal || null };
  }

  function nearestColumn(cell, cols) {
    const L = cell.x, R = cell.x + cell.w, C = cell.x + cell.w / 2;
    let best = null, bestD = Infinity;
    for (const [name, h] of Object.entries(cols)) {
      if (!h) continue;
      const hl = h.x, hr = h.x + h.w, hc = h.x + h.w / 2;
      const d = Math.min(Math.abs(C - hc), Math.abs(R - hr), Math.abs(L - hl));
      if (d < bestD) { bestD = d; best = name; }
    }
    return best;
  }

  function finalizePdfTxn(t, state) {
    const rows = t.rows;
    const first = rows[0];
    const dm = matchDate(first.text, true);
    if (!dm) return null;
    const allText = rows.map((r) => r.text).join(' ');
    // index of the cell holding the date
    let dateIdx = first.cells.findIndex((c) => matchDate(c.str, true) || matchDate(c.str, false));
    if (dateIdx < 0) dateIdx = 0;

    const descParts = [];
    const moneyCells = [];
    rows.forEach((r, ri) => {
      let pendingSign = null;
      r.cells.forEach((c, ci) => {
        if (ri === 0 && ci < dateIdx) return;
        let s = c.str.trim();
        if (!s) return;
        if (ri === 0 && ci === dateIdx) {
          const m = matchDate(s, true) || matchDate(s, false);
          s = m ? s.slice(m.end).trim() : s;
          if (!s) return;
        }
        if (/^[+\-−–]$/.test(s)) { pendingSign = s === '+' ? 'credit' : 'debit'; return; }  // sign printed as its own item
        if (isMoneyCell(s)) { c.signType = pendingSign; pendingSign = null; moneyCells.push(c); return; }
        pendingSign = null;
        if (/^(cr|dr|credit|credited|debit|debited)\.?:?$/i.test(s)) return;                // direction label, not part of the payee
        const dd = matchDate(s, false);
        if (dd && dd.raw.length >= s.length - 1) return;               // value date
        if (/^\d{1,2}:\d{2}(:\d{2})?\s*([ap]m)?$/i.test(s)) return;   // time only
        descParts.push(s);
      });
    });
    let desc = '';
    for (const p of descParts) {
      if (!desc) desc = p;
      else desc += /[\/\-]$/.test(desc) ? p : ' ' + p;
    }
    desc = desc.replace(/\s+/g, ' ').trim();
    if (SKIP_DESC.test(desc)) return null;

    let amount = null, type = null, balance = null;
    const cols = state.cols;
    if (cols) {
      const picks = { debit: null, credit: null };
      for (const c of moneyCells) {
        if (!MONEY_DECIMAL.test(c.str.trim())) continue;
        const where = nearestColumn(c, { debit: cols.debit, credit: cols.credit, balance: cols.balance });
        if (where === 'balance') balance = parseMoney(c.str).val;
        else if (where && !picks[where]) picks[where] = parseMoney(c.str);
      }
      if (picks.debit && picks.debit.val > 0 && !(picks.credit && picks.credit.val > 0)) { amount = picks.debit.val; type = 'debit'; }
      else if (picks.credit && picks.credit.val > 0 && !(picks.debit && picks.debit.val > 0)) { amount = picks.credit.val; type = 'credit'; }
    }
    if (amount === null) {
      const vals = moneyCells.map((c) => ({ m: parseMoney(c.str), s: c.str, c })).filter((x) => x.m);
      if (!vals.length) return null;
      const hasBal = vals.length >= 2;
      const a = hasBal ? vals[vals.length - 2] : vals[0];
      if (hasBal) balance = vals[vals.length - 1].m.val;
      amount = a.m.val;
      type = a.m.dir || a.c.signType || (a.m.neg ? 'debit' : a.m.pos ? 'credit' : null);
      if (!type && state.prevBalance !== null && balance !== null) {
        const delta = balance - state.prevBalance;
        if (Math.abs(delta - amount) < 0.011) type = 'credit';
        else if (Math.abs(delta + amount) < 0.011) type = 'debit';
      }
      if (!type) type = guessType(allText) || 'debit';
    }
    if (!(amount > 0)) return null;
    // If the statement says "credited"/"debited"/"received"/"paid" outright, trust that over column positions.
    const said = explicitType(rows.flatMap((r) => r.cells.map((c) => c.str)), allText);
    if (said) type = said;
    if (balance !== null) state.prevBalance = balance;

    const rest = first.text.slice(dm.end);
    let time = findTime(rest.slice(0, 24));
    if (!time) {
      for (const r of rows) {
        const c = r.cells.find((x) => /^\d{1,2}:\d{2}(:\d{2})?\s*([ap]m)?$/i.test(x.str.trim()));
        if (c) { time = findTime(c.str); break; }
      }
    }
    return { dateMatch: dm, time, desc, amount, type, ref: '' };
  }

  function pdfRowsToRaws(rows) {
    const state = { cols: null, prevBalance: null };
    const raws = [];
    const stats = { skippedNoDate: 0, skippedNoAmount: 0, skippedFailed: 0, warnings: [] };
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const r = finalizePdfTxn(cur, state);
      if (r) raws.push(r);
      else if (!SKIP_DESC.test(cur.rows.map((x) => x.text).join(' '))) stats.skippedNoAmount++;
      cur = null;
    };
    for (const row of rows) {
      const text = row.text.trim();
      if (!text) continue;
      const header = detectPdfHeader(row);
      if (header) { flush(); state.cols = header; continue; }
      if (DATE_RANGE.test(text)) { flush(); continue; }   // e.g. "01 April 2026 - 30 September 2026" period line
      if (matchDate(text, true)) {
        flush();
        cur = { rows: [row] };
        continue;
      }
      if (NOISE.test(text)) { flush(); continue; }
      if (cur && cur.rows.length < 6) cur.rows.push(row);
    }
    flush();
    return { raws, stats };
  }

  function groupPdfRows(items) {
    const rows = [];
    const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
    for (const it of sorted) {
      const last = rows[rows.length - 1];
      const tol = Math.max(2.5, it.h * 0.45);
      if (last && Math.abs(last.y - it.y) <= tol) last.cells.push(it);
      else rows.push({ y: it.y, cells: [it] });
    }
    for (const r of rows) {
      r.cells.sort((a, b) => a.x - b.x);
      r.cells = r.cells.flatMap(explodeMoney);
      let text = '';
      let prevEnd = null;
      for (const c of r.cells) {
        if (prevEnd !== null && c.x - prevEnd > 1.2 && !/\s$/.test(text)) text += ' ';
        text += c.str;
        prevEnd = c.x + c.w;
      }
      r.text = text.replace(/\s+/g, ' ').trim();
    }
    return rows;
  }

  async function readPdfRows(file, askPassword) {
    if (!global.pdfjsLib) throw new Error('PDF reader not loaded');
    global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    const data = new Uint8Array(await file.arrayBuffer());
    let pdf = null, password;
    for (let attempt = 0; attempt < 4 && !pdf; attempt++) {
      try {
        pdf = await global.pdfjsLib.getDocument({ data: data.slice(), password }).promise;
      } catch (e) {
        if (e && e.name === 'PasswordException') {
          password = await askPassword(e.code === 2);
          if (password == null) throw new Error('Password required — import cancelled.');
        } else throw e;
      }
    }
    if (!pdf) throw new Error('Could not open the PDF (wrong password?).');
    const all = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const items = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.height || it.transform[3] || 8) });
      }
      all.push(...groupPdfRows(items));
    }
    return all;
  }

  /* ---------------- entry point ---------------- */

  async function parseFile(file, opts) {
    opts = opts || {};
    const name = file.name || 'statement';
    const isPdf = /\.pdf$/i.test(name) || file.type === 'application/pdf';
    if (isPdf) {
      const rows = await readPdfRows(file, opts.askPassword || (async () => null));
      const textLen = rows.reduce((a, r) => a + r.text.length, 0);
      if (textLen < 30) {
        return { kind: 'error', message: 'This PDF has no readable text (it looks like a scanned image). Download the digital statement from your bank app, or use the CSV version.' };
      }
      const { raws, stats } = pdfRowsToRaws(rows);
      if (!raws.length) {
        return { kind: 'error', message: 'No transactions could be found in this PDF. Its layout may not be supported yet — try the CSV/Excel version of the statement.' };
      }
      return finishRaws(raws, stats, name);
    }
    const text = await file.text();
    const rows = parseCSVText(text);
    if (rows.length < 2) return { kind: 'error', message: 'The file looks empty.' };
    let det = opts.mapping || autoDetectCSV(rows);
    if (!det) return { kind: 'needsMapping', rows: rows.slice(0, 60), allRows: rows };
    const { raws, stats } = csvToRaws(rows, det.headerIdx, det.map);
    if (!raws.length) return { kind: 'error', message: 'No transactions found. Check that the file is a transaction statement.' };
    return finishRaws(raws, stats, name);
  }

  global.UPIParser = {
    parseFile, parseNarration, parseCSVText, matchDate, resolveDate, detectOrder, findTime, parseMoney, buildTxns,
    csvToRaws, finishRaws, autoDetectCSV, pdfRowsToRaws, groupPdfRows, toTitle, payeeKeyOf,
  };
})(window);

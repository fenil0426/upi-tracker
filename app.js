'use strict';
(function () {
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const UNC = 'Uncategorised';
  const RECEIVED = 'Received';
  const SELF = 'Self transfer';
  const SALARY = 'Salary';
  const isSelf = (t) => t.kind === 'self';
  const DEFAULT_CATS = ['Food & Hotels', 'Groceries', 'Local Store', 'Transport', 'Auto / Cab Driver', 'Travel & Stay',
    'Bills & Recharge', 'Shopping', 'Health', 'Entertainment', 'Education', 'Friends & Family', 'Other'];

  /* keyword rules, first match wins (checked against payee + narration) */
  const RULES = [
    ['Food & Hotels', /swiggy|zomato|restaurant|resto\b|restro|cafe|café|hotel|dhaba|bakery|biryani|pizza|burger|kitchen|bhojan|canteen|\bmess\b|sweets|\bchai\b|\btea\b|juice|domino|mcdonald|\bkfc\b|starbucks|subway|barista|ice ?cream|\bfood|eatery|tiffin|udupi|bhavan|bhawan/i],
    ['Groceries', /bigbasket|blinkit|zepto|instamart|jiomart|dmart|d-mart|avenue supermarts|kirana|general store|provision|supermarket|supermart|\bmart\b|grocer|vegetable|\bfruits?\b|dairy|\bmilk\b|reliance fresh|spencer/i],
    ['Transport', /\buber\b|\bola\b|olacabs|rapido|\bauto\b|rickshaw|\bcab\b|taxi|metro|fastag|petrol|\bfuel|\bhpcl|\bbpcl|\biocl|indian ?oil|bharat petroleum|hindustan petroleum|\bshell\b|parking|\btoll\b|bmtc|ksrtc|msrtc|\bbus\b/i],
    ['Travel & Stay', /irctc|redbus|makemytrip|goibibo|\boyo\b|airbnb|cleartrip|indigo|air india|vistara|akasa|yatra|ixigo|lodge|resort|hostel|travels|railway/i],
    ['Bills & Recharge', /electric|bescom|msedcl|tneb|tata power|billdesk|\bbill\b|recharge|airtel|\bjio\b|vodafone|\bvi\b|bsnl|broadband|fibernet|\bgas\b|\blpg\b|\bwater\b|\bdth\b|tata play|insurance|\blic\b|postpaid|prepaid|municipal|\btax\b|\brent\b|\bcred\b/i],
    ['Health', /pharm|medical|medico|chemist|hospital|clinic|apollo|1mg|netmeds|\blabs?\b|diagnostic|dental|doctor|\bdr\b|health/i],
    ['Entertainment', /netflix|hotstar|spotify|bookmyshow|\bpvr\b|\binox\b|prime video|youtube|gaming|steam|google play|cinema|movie|\bgym\b|fitness|cult\.fit/i],
    ['Education', /school|college|universit|tuition|coaching|course|udemy|byju|unacademy|\bfees?\b|library|academy|institute/i],
    ['Shopping', /amazon|flipkart|myntra|ajio|meesho|nykaa|decathlon|lifestyle|westside|pantaloons|shoppers stop|croma|reliance digital|fashion|garment|textile|footwear|electronics|mobile|cloth|boutique|jewel|\bmall\b/i],
    ['Local Store', /\bstores?\b|\bshop\b|traders?|enterprises|agency|agencies/i],
  ];

  /* ---------------- store ---------------- */

  const KEY = 'upiTracker.v1';
  function loadStore() {
    try {
      const j = JSON.parse(localStorage.getItem(KEY));
      if (j && Array.isArray(j.txns)) {
        return {
          txns: j.txns, tags: j.tags || {}, categories: Array.isArray(j.categories) && j.categories.length ? j.categories : DEFAULT_CATS.slice(),
          savings: j.savings || {}, settings: Object.assign({ threshold: 15, notSalary: {} }, j.settings),
        };
      }
    } catch (e) { /* storage unavailable or corrupt */ }
    return emptyStore();
  }
  function emptyStore() {
    return { txns: [], tags: {}, categories: DEFAULT_CATS.slice(), savings: {}, settings: { threshold: 15, notSalary: {} } };
  }
  let store = loadStore();
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
    catch (e) { toast('Could not save in this browser (storage full or blocked). Use Data → Backup to keep your data.'); return false; }
  }

  /* ---------------- formatting ---------------- */

  const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
  const fmt = (n) => (Math.abs(n - Math.round(n)) < 0.005 ? inr0.format(n) : inr2.format(n));
  const fmt0 = (n) => inr0.format(n);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtDate = (iso) => { const [y, m, d] = iso.split('-'); return +d + ' ' + MON[+m - 1] + ' ' + y; };
  const fmtTime = (t) => { if (!t) return ''; let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return h + ':' + String(m).padStart(2, '0') + ' ' + ap; };
  const monthLabel = (ym) => { const [y, m] = ym.split('-'); return MON[+m - 1] + ' ' + y; };
  const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
  }

  function ask(dlg) {
    return new Promise((resolve) => {
      dlg.returnValue = '';
      dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true });
      dlg.showModal();
    });
  }

  /* ---------------- categories ---------------- */

  function keywordCat(t) {
    const hay = t.payee + ' ' + t.desc;
    for (const [cat, re] of RULES) if (re.test(hay)) return cat;
    return null;
  }
  function catOf(t) {
    if (isSelf(t)) return SELF;
    const tag = store.tags[t.payeeKey];
    if (tag) return tag;
    if (t.type === 'credit') return RECEIVED;
    return keywordCat(t) || UNC;
  }
  function allCats() {
    const s = new Set(store.categories);
    Object.values(store.tags).forEach((c) => s.add(c));
    return Array.from(s).filter((c) => c !== UNC && c !== RECEIVED && c !== SELF && c !== SALARY); // the built-in special ones are listed separately
  }
  function catOptions(selected, opts) {
    opts = opts || {};
    const list = [];
    if (opts.auto) list.push(['', 'Auto-detect']);
    list.push([UNC, UNC]);
    if (!opts.hideReceived) { list.push([RECEIVED, RECEIVED]); list.push([SALARY, SALARY]); }
    if (selected === SELF) list.push([SELF, SELF]);
    allCats().forEach((c) => list.push([c, c]));
    let html = list.map(([v, l]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(l)}</option>`).join('');
    if (!opts.noNew) html += '<option value="__new">＋ New category…</option>';
    return html;
  }
  function tagPayee(key, cat) {
    if (cat === '__new') {
      const name = (prompt('Name for the new category (e.g. Auto / Cab Driver):') || '').trim().slice(0, 40);
      if (!name) { renderAll(); return; }
      if (!allCats().some((c) => c.toLowerCase() === name.toLowerCase())) store.categories.push(name);
      cat = allCats().find((c) => c.toLowerCase() === name.toLowerCase()) || name;
    }
    if (cat === UNC) delete store.tags[key];
    else store.tags[key] = cat;
    save();
    const n = store.txns.filter((t) => t.payeeKey === key).length;
    const who = (store.txns.find((t) => t.payeeKey === key) || {}).payee || 'payee';
    toast(cat === UNC ? `Cleared the tag for ${who}.` : `${who} → ${cat} (${n} payment${n === 1 ? '' : 's'})`);
    renderAll();
  }

  /* ---------------- import ---------------- */

  function askPassword(wrong) {
    $('#pwMsg').textContent = wrong
      ? 'That password didn’t work. Try again.'
      : 'This statement is password-protected. Banks often use your date of birth or part of your phone number. The password is only used on this device.';
    $('#pwInput').value = '';
    return ask($('#pwDlg')).then((r) => (r === 'ok' ? $('#pwInput').value : null));
  }

  const ROLES = [['', '— ignore —'], ['date', 'Date'], ['desc', 'Description'], ['debit', 'Debit / Withdrawal'], ['credit', 'Credit / Deposit'],
    ['amount', 'Amount (single column)'], ['drcr', 'Dr/Cr or Type'], ['ref', 'Reference no.'], ['time', 'Time'], ['balance', 'Balance']];

  async function askMapping(rows) {
    const ncol = Math.min(Math.max(...rows.map((r) => r.length)), 14);
    const shown = rows.slice(0, 8);
    let html = '<table><thead><tr><th>Row</th>';
    for (let c = 0; c < ncol; c++) html += `<th><select data-col="${c}">${ROLES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></th>`;
    html += '</tr></thead><tbody>';
    shown.forEach((r, i) => {
      html += `<tr><td>${i + 1}</td>`;
      for (let c = 0; c < ncol; c++) html += `<td>${esc((r[c] || '').slice(0, 40))}</td>`;
      html += '</tr>';
    });
    $('#mapTable').innerHTML = html + '</tbody></table>';
    $('#mapErr').hidden = true;
    $('#mapStart').value = 2;
    let result = null;
    const confirmBtn = $('#mapConfirm');
    const onClick = (e) => {
      const map = { desc: [] };
      $$('#mapTable select').forEach((sel) => {
        const c = +sel.dataset.col, role = sel.value;
        if (!role) return;
        if (role === 'desc') map.desc.push(c); else if (map[role] === undefined) map[role] = c;
      });
      const hasAmt = map.amount !== undefined || map.debit !== undefined || map.credit !== undefined;
      if (map.date === undefined || !hasAmt) {
        e.preventDefault();
        const err = $('#mapErr');
        err.textContent = 'Please choose a Date column and an Amount (or Debit/Credit) column.';
        err.hidden = false;
        return;
      }
      result = { headerIdx: Math.max(0, +$('#mapStart').value || 2) - 2, map };
    };
    confirmBtn.addEventListener('click', onClick);
    const r = await ask($('#mapDlg'));
    confirmBtn.removeEventListener('click', onClick);
    return r === 'ok' ? result : null;
  }

  let pending = null; // { newTxns }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const results = [];
    toast('Reading ' + (files.length === 1 ? files[0].name : files.length + ' files') + '…');
    for (const f of files) {
      try {
        let res = await UPIParser.parseFile(f, { askPassword });
        if (res.kind === 'needsMapping') {
          const mapping = await askMapping(res.rows);
          if (!mapping) { results.push({ name: f.name, error: 'Skipped — no column mapping chosen.' }); continue; }
          res = await UPIParser.parseFile(f, { mapping });
        }
        if (res.kind === 'error') results.push({ name: f.name, error: res.message });
        else results.push({ name: f.name, res });
      } catch (e) {
        results.push({ name: f.name, error: (e && e.message) || String(e) });
      }
    }
    showImportPreview(results);
  }

  function showImportPreview(results) {
    const have = new Set(store.txns.map((t) => t.id));
    const batch = new Set();
    const newTxns = [];
    let html = '';
    let totalFound = 0, totalDup = 0;
    for (const [ri, r] of results.entries()) {
      html += `<div class="fileblock"><h3>${esc(r.name)}</h3>`;
      if (r.error) { html += `<div class="warnbox">${esc(r.error)}</div></div>`; continue; }
      const rows = r.res.txns.map((orig) => {
        const t = r.swap ? { ...orig, type: orig.type === 'debit' ? 'credit' : 'debit' } : orig;
        const dup = have.has(t.id) || batch.has(t.id);
        if (!dup) { batch.add(t.id); newTxns.push(t); }
        return { t, dup };
      });
      const nPaid = rows.filter((x) => x.t.type === 'debit').length;
      html += `<div class="stats"><span class="debit"><b>${nPaid}</b> paid (debited)</span><span class="credit"><b>${rows.length - nPaid}</b> received (credited)</span>` +
        `<label class="check" style="margin-left:auto"><input type="checkbox" data-swap="${ri}"${r.swap ? ' checked' : ''}> Swap paid ↔ received</label></div>`;
      const dates = rows.map((x) => x.t.date).sort();
      const nNew = rows.filter((x) => !x.dup).length;
      totalFound += rows.length; totalDup += rows.length - nNew;
      const s = r.res.stats;
      html += `<div class="stats"><span><b>${rows.length}</b> transactions found</span><span><b>${nNew}</b> new</span><span><b>${rows.length - nNew}</b> already imported</span>` +
        `<span>Dates: <b>${fmtDate(dates[0])}</b> → <b>${fmtDate(dates[dates.length - 1])}</b></span></div>`;
      const notes = [];
      if (s.skippedNoDate) notes.push(`${s.skippedNoDate} row${s.skippedNoDate === 1 ? '' : 's'} skipped because no valid date could be read`);
      if (s.skippedNoAmount) notes.push(`${s.skippedNoAmount} row${s.skippedNoAmount === 1 ? '' : 's'} skipped because no amount was found`);
      if (s.skippedFailed) notes.push(`${s.skippedFailed} failed/cancelled/pending transaction${s.skippedFailed === 1 ? '' : 's'} ignored`);
      if (r.res.dateOrder === 'mdy') notes.push('Dates were read as month/day/year');
      if (notes.length) html += `<div class="warnbox">${notes.map(esc).join('<br>')}</div>`;
      const sorted = rows.slice().sort((a, b) => (b.t.date + b.t.time).localeCompare(a.t.date + a.t.time)).slice(0, 200);
      html += '<div class="scroll"><table><thead><tr><th>Date made</th><th>Payee</th><th>Type</th><th class="r">Amount</th><th></th></tr></thead><tbody>' +
        sorted.map(({ t, dup }) => `<tr${dup ? ' style="opacity:.5"' : ''}><td>${fmtDate(t.date)}${t.time ? ' · ' + fmtTime(t.time) : ''}</td><td>${esc(t.payee)}</td>` +
          `<td><span class="pill ${t.type}" style="margin:0">${t.type === 'debit' ? 'Paid' : 'Received'}</span></td><td class="r ${t.type}">${fmt(t.amount)}</td><td>${dup ? 'duplicate' : ''}</td></tr>`).join('') +
        '</tbody></table></div>';
      if (rows.length > 200) html += `<p class="note">Showing the 200 most recent of ${rows.length}.</p>`;
      html += '</div>';
    }
    pending = { newTxns, results };
    const body = $('#importBody');
    const keep = $('#importDlg').scrollTop;
    body.innerHTML = html || '<p>Nothing to import.</p>';
    $('#importDlg').scrollTop = keep;
    const btn = $('#importConfirm');
    btn.disabled = newTxns.length === 0;
    $('#importMore').disabled = newTxns.length === 0;
    btn.textContent = newTxns.length ? `Add ${newTxns.length} transaction${newTxns.length === 1 ? '' : 's'}` : 'Nothing new to add';
    const dlg = $('#importDlg');
    if (!dlg.open) { dlg.returnValue = ''; dlg.showModal(); }
  }

  /* ---------------- derived data ---------------- */

  const sortKey = (t) => t.date + ' ' + (t.time || '00:00');
  const sum = (arr) => arr.reduce((a, t) => a + t.amount, 0);

  function groupBy(arr, fn) {
    const m = new Map();
    for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    return m;
  }

  function monthRange(ym) {
    const [y, m] = ym.split('-').map(Number);
    return [ym + '-01', ym + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0')];
  }

  /* ---------------- UI state ---------------- */

  const ui = { tab: 'overview', month: 'all', checkMonth: '', q: '', from: '', to: '', cat: 'all', type: 'all', mode: 'all', sortDir: 'desc', limit: 150, pq: '', untagged: false, plimit: 100 };

  function setTab(name) {
    ui.tab = name;
    $$('.tabs button').forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
    $$('main .panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    renderAll();
  }

  function renderAll() {
    const has = store.txns.length > 0;
    $('#empty').hidden = has;
    $$('main .panel').forEach((p) => { p.hidden = p.id !== 'tab-' + ui.tab || (p.id === 'tab-overview' && !has); });
    renderOverview();
    renderTransactions();
    renderPayees();
    renderData();
  }

  /* ---------------- month check, spending targets, savings ---------------- */

  const todayYM = () => todayISO().slice(0, 7);
  const threshold = () => store.settings.threshold || 15;

  /** Per-month totals (own-account transfers excluded). */
  function monthStats() {
    const m = {};
    for (const t of store.txns) {
      if (isSelf(t)) continue;
      const s = m[t.date.slice(0, 7)] || (m[t.date.slice(0, 7)] = { spent: 0, recd: 0, nDebit: 0, cats: {} });
      if (t.type === 'debit') {
        s.spent += t.amount; s.nDebit++;
        const c = catOf(t);
        s.cats[c] = (s.cats[c] || 0) + t.amount;
      } else s.recd += t.amount;
    }
    return m;
  }

  /** How far through the month we are (1 for finished months), so a half-finished month isn't judged against a whole one. */
  function paceFactor(ym) {
    if (ym !== todayYM()) return 1;
    const d = new Date();
    return d.getDate() / new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  }

  /** Is this month higher or lower than the other months? null when there isn't enough history. */
  function monthVerdict(ym, stats) {
    const s = stats[ym];
    if (!s || !s.nDebit) return null;
    const others = Object.keys(stats).filter((k) => k !== ym && k !== todayYM() && stats[k].nDebit > 0);
    if (others.length < 2) return null;
    const f = paceFactor(ym);
    const usual = others.reduce((a, k) => a + stats[k].spent, 0) / others.length;
    const expected = usual * f;
    const pct = Math.round((s.spent / expected - 1) * 100);
    const early = f < 0.25;
    const T = threshold();
    return { ym, spent: s.spent, usual, expected, pct, others, pace: f < 1, early, state: early ? 'flat' : pct > T ? 'bad' : pct < -T ? 'good' : 'flat' };
  }

  /** Categories where this month differs clearly from the usual. */
  function categoryGaps(v, stats) {
    const f = paceFactor(v.ym);
    const cats = new Set(Object.keys(stats[v.ym].cats));
    v.others.forEach((k) => Object.keys(stats[k].cats).forEach((c) => cats.add(c)));
    const rows = [];
    for (const c of cats) {
      const now = stats[v.ym].cats[c] || 0;
      const usual = (v.others.reduce((a, k) => a + (stats[k].cats[c] || 0), 0) / v.others.length) * f;
      const diff = now - usual;
      if (Math.abs(diff) >= Math.max(100, (usual * threshold()) / 100)) rows.push({ c, now, usual, diff });
    }
    return rows.sort((a, b) => b.diff - a.diff);
  }

  const chipText = (pct) => (pct > 0 ? '+' : pct < 0 ? '−' : '') + Math.abs(pct) + '%';

  function monthCheckHTML(stats) {
    const usable = Object.keys(stats).filter((k) => stats[k].nDebit > 0).sort();
    if (usable.length < 3) {
      return `<div class="card"><h3>Is this month high or low?</h3><p class="note">Import at least 3 months of payments and I’ll show whether a month was <b class="bad-t">higher</b> or <b class="good-t">lower</b> than your usual — red when you overspend, green when you spend less.</p></div>`;
    }
    const ym = ui.checkMonth && usable.includes(ui.checkMonth) ? ui.checkMonth : usable[usable.length - 1];
    const v = monthVerdict(ym, stats);
    const head = `<div class="row"><h3>Is this month high or low?</h3><span class="ctrls"><select id="mcMonth" aria-label="Month to check">${usable.slice().reverse().map((m) => `<option value="${m}"${m === ym ? ' selected' : ''}>${monthLabel(m)}</option>`).join('')}</select>
      <label>Red/green at ± <select id="mcThr" aria-label="Sensitivity">${[10, 15, 25].map((n) => `<option value="${n}"${n === threshold() ? ' selected' : ''}>${n}%</option>`).join('')}</select></label></span></div>`;
    if (!v) return `<div class="card">${head}<p class="note">Not enough other months to compare ${monthLabel(ym)} with. Import at least two more months.</p></div>`;
    const name = monthLabel(ym);
    let title, detail;
    if (v.early) { title = `${name}: too early to judge`; detail = `You’ve spent ${fmt0(v.spent)} so far. Check back after the first week.`; }
    else if (v.state === 'bad') { title = `${name} is higher than usual`; detail = `You spent ${fmt0(v.spent)}${v.pace ? ' so far' : ''} — ${v.pct}% more than your usual ${fmt0(v.expected)}${v.pace ? ' by this date' : ''}.`; }
    else if (v.state === 'good') { title = `${name} is lower than usual`; detail = `You spent ${fmt0(v.spent)}${v.pace ? ' so far' : ''} — ${Math.abs(v.pct)}% less than your usual ${fmt0(v.expected)}${v.pace ? ' by this date' : ''}. Nice.`; }
    else { title = `${name} is about the same as usual`; detail = `You spent ${fmt0(v.spent)}${v.pace ? ' so far' : ''} against a usual ${fmt0(v.expected)}${v.pace ? ' by this date' : ''}.`; }
    const gaps = v.early ? [] : categoryGaps(v, stats);
    const over = gaps.filter((g) => g.diff > 0), under = gaps.filter((g) => g.diff < 0).reverse();
    const li = (g, cls) => `<li><span class="chip ${cls}">${g.diff > 0 ? '+' : '−'}${fmt0(Math.abs(g.diff))}</span> <b>${esc(g.c)}</b> — ${fmt0(g.now)} vs usual ${fmt0(g.usual)}</li>`;
    const saved = over.reduce((a, g) => a + g.diff, 0);
    return `<div class="card">${head}
      <div class="verdict ${v.state}"><span class="light" aria-hidden="true"></span><div><b>${esc(title)}</b><div>${esc(detail)}</div></div></div>
      ${over.length ? `<h4>Where you spent more than usual</h4><ul class="gaps">${over.slice(0, 6).map((g) => li(g, 'bad')).join('')}</ul>
        <p class="tip">Bringing these back to your usual would ${v.pace ? 'keep' : 'have kept'} about <b>${fmt0(saved)}</b> in your pocket${v.pace ? ' this month' : ''}. A good target for next month: stay near the “usual” numbers.</p>` : ''}
      ${under.length ? `<h4>Where you spent less than usual</h4><ul class="gaps">${under.slice(0, 6).map((g) => li(g, 'good')).join('')}</ul>` : ''}
      ${!gaps.length && !v.early ? '<p class="note">No category stands out — your spending pattern looks steady.</p>' : ''}
      <p class="note">“Usual” = your average over the other ${v.others.length} month${v.others.length === 1 ? '' : 's'} of imported payments. A month with only part of a statement can look low. This is simple arithmetic on your own history, not financial advice.</p></div>`;
  }

  /* ---- salary & savings ---- */

  const SAL_MIN = 5000;
  const salaryTxns = () => store.txns.filter((t) => t.type === 'credit' && !isSelf(t) && store.tags[t.payeeKey] === SALARY).sort((a, b) => sortKey(b).localeCompare(sortKey(a)));

  /** A sender who pays a similar, sizeable amount in several different months looks like a salary. */
  function salaryCandidate() {
    if (store.txns.some((t) => store.tags[t.payeeKey] === SALARY)) return null;
    const ignored = store.settings.notSalary || {};
    const pool = store.txns.filter((t) => t.type === 'credit' && !isSelf(t) && !store.tags[t.payeeKey] && !ignored[t.payeeKey] && t.amount >= SAL_MIN);
    let best = null;
    for (const [key, a] of groupBy(pool, (t) => t.payeeKey)) {
      const amts = a.map((t) => t.amount).sort((x, y) => x - y);
      const med = amts[Math.floor(amts.length / 2)];
      const near = new Set(a.filter((t) => Math.abs(t.amount - med) <= med * 0.25).map((t) => t.date.slice(0, 7)));
      if (near.size >= 2 && (!best || med > best.med)) best = { key, name: a[0].payee, med, n: near.size };
    }
    return best;
  }

  /** What you typically spent in earlier salary months, to help pick a sensible amount to set aside. */
  function usualLeftover(latest, stats) {
    const sal = {};
    salaryTxns().forEach((t) => { const k = t.date.slice(0, 7); sal[k] = (sal[k] || 0) + t.amount; });
    const ks = Object.keys(sal).filter((k) => k !== latest.date.slice(0, 7) && k !== todayYM() && stats[k] && stats[k].nDebit > 0);
    if (!ks.length) return null;
    const avg = (f) => ks.reduce((a, k) => a + f(k), 0) / ks.length;
    const spent = avg((k) => stats[k].spent);
    return { n: ks.length, spent, left: Math.max(0, avg((k) => sal[k]) - spent) };
  }

  function addMonths(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1 + n, d);
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  }

  function savingsHTML(stats) {
    const sal = salaryTxns();
    if (!sal.length) {
      const c = salaryCandidate();
      if (!c) return '';
      return `<div class="card save"><h3>Is this your salary?</h3><p class="note"><b>${esc(c.name)}</b> sends you about <b>${fmt0(c.med)}</b> in ${c.n} different months. If it’s your salary, I’ll ask how much you’d like to set aside each time it arrives.</p>
        <div class="btns"><button class="primary" type="button" data-salyes="${esc(c.key)}">Yes, it’s my salary</button><button class="ghost" type="button" data-salno="${esc(c.key)}">No</button></div></div>`;
    }
    const st = sal[0];
    const plan = store.savings[st.id];
    if (!plan) {
      const h = usualLeftover(st, stats);
      const histAmt = h && h.left > 0 ? Math.floor((h.left * 0.8) / 100) * 100 : 0;
      return `<div class="card save" data-sal="${st.amount}" data-id="${esc(st.id)}"><h3>💰 Your salary of ${fmt0(st.amount)} came in on ${fmtDate(st.date)}. Set some aside?</h3>
        ${h ? `<p class="note">In your earlier ${h.n} salary month${h.n === 1 ? '' : 's'} you spent about ${fmt0(h.spent)} on average, leaving roughly ${fmt0(h.left)}.</p>` : '<p class="note">Pick a share to put away first, then spend what’s left. I’ll track how you’re doing.</p>'}
        <div class="btns">${[10, 20, 30].map((p) => `<button class="ghost" type="button" data-saveamt="${Math.round((st.amount * p) / 1000) * 10}">${p}% ·${fmt0(Math.round((st.amount * p) / 1000) * 10)}</button>`).join('')}${histAmt ? `<button class="ghost" type="button" data-saveamt="${histAmt}">Comfortable · ${fmt0(histAmt)}</button>` : ''}</div>
        <div class="saverow"><label>Or type an amount (₹) <input id="saveAmt" type="number" min="1" max="${Math.floor(st.amount)}" step="1" inputmode="numeric"></label><button class="primary" type="button" id="saveSet">Set aside</button><button class="ghost" type="button" id="saveSkip">Not now</button></div></div>`;
    }
    if (plan.skipped || !(plan.amount > 0)) {
      return `<div class="card save"><h3>Savings plan</h3><p class="note">You skipped saving from your ${fmtDate(st.date)} salary.</p><div class="btns"><button class="ghost" type="button" data-savechg="${esc(st.id)}">Plan savings now</button></div></div>`;
    }
    const spentSince = store.txns.filter((t) => t.type === 'debit' && !isSelf(t) && t.date >= st.date).reduce((a, t) => a + t.amount, 0);
    const canSpend = Math.max(0, st.amount - plan.amount);
    const left = canSpend - spentSince;
    const next = addMonths(st.date, 1);
    const daysLeft = Math.max(1, Math.ceil((new Date(next + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 864e5));
    const usedPct = canSpend ? Math.min(100, (spentSince / canSpend) * 100) : 100;
    const msg = left >= 0
      ? `You can still spend <b>${fmt0(left)}</b> — about <b>${fmt0(left / daysLeft)}</b> a day until ${fmtDate(next)} — and your ${fmt0(plan.amount)} stays safe.`
      : `You’ve spent <b>${fmt0(-left)}</b> more than planned, which is eating into the ${fmt0(plan.amount)} you set aside.`;
    return `<div class="card save"><h3>Savings plan <span class="sub">from your ${fmtDate(st.date)} salary</span></h3>
      <div class="tiles inner"><div><div class="label">Salary</div><b>${fmt0(st.amount)}</b></div><div><div class="label">Set aside</div><b class="credit">${fmt0(plan.amount)}</b></div><div><div class="label">To spend</div><b>${fmt0(canSpend)}</b></div><div><div class="label">Spent so far</div><b class="debit">${fmt0(spentSince)}</b></div></div>
      <div class="meter"><span class="${left < 0 ? 'bad' : usedPct > 85 ? 'warn' : 'good'}" style="width:${usedPct}%"></span></div>
      <p class="${left < 0 ? 'bad-t' : ''}">${msg}</p>
      <div class="btns"><button class="ghost" type="button" data-savechg="${esc(st.id)}">Change amount</button></div></div>`;
  }

  /* ---------------- overview ---------------- */

  function renderOverview() {
    const el = $('#tab-overview');
    if (!store.txns.length) { el.innerHTML = ''; return; }
    const real = store.txns.filter((t) => !isSelf(t)); // moves between your own accounts aren't spending or income
    const months = Array.from(new Set(real.map((t) => t.date.slice(0, 7)))).sort().reverse();
    if (ui.month !== 'all' && !months.includes(ui.month)) ui.month = 'all';
    const list = ui.month === 'all' ? real : real.filter((t) => t.date.startsWith(ui.month));
    const debits = list.filter((t) => t.type === 'debit');
    const credits = list.filter((t) => t.type === 'credit');
    const biggest = debits.reduce((b, t) => (!b || t.amount > b.amount ? t : b), null);

    // untagged
    const unc = debits.filter((t) => catOf(t) === UNC);
    const uncPayees = new Set(unc.map((t) => t.payeeKey)).size;

    // categories
    const byCat = Array.from(groupBy(debits, catOf)).map(([c, a]) => [c, sum(a)]).sort((a, b) => b[1] - a[1]);
    const totalSpent = sum(debits) || 1;

    // monthly paid vs received
    const monthly = Array.from(groupBy(real, (t) => t.date.slice(0, 7))).map(([m, a]) => [m, sum(a.filter((t) => t.type === 'debit')), sum(a.filter((t) => t.type === 'credit'))]).sort((a, b) => a[0].localeCompare(b[0])).slice(-12);
    const maxM = Math.max(1, ...monthly.map((x) => Math.max(x[1], x[2])));

    // money received, by sender
    const recTop = Array.from(groupBy(credits, (t) => t.payeeKey)).map(([k, a]) => ({ name: a[0].payee, total: sum(a), n: a.length })).sort((a, b) => b.total - a.total).slice(0, 8);
    const maxR = Math.max(1, ...recTop.map((x) => x.total));

    // top payees
    const top = Array.from(groupBy(debits, (t) => t.payeeKey)).map(([k, a]) => ({ name: a[0].payee, key: k, total: sum(a), n: a.length })).sort((a, b) => b.total - a.total).slice(0, 8);
    const maxP = Math.max(1, ...top.map((x) => x.total));

    const stats = monthStats();

    el.innerHTML = `
      <div class="row">
        <h2>${ui.month === 'all' ? 'All time' : monthLabel(ui.month)}</h2>
        <select id="ovMonth" aria-label="Month"><option value="all">All time</option>${months.map((m) => `<option value="${m}"${m === ui.month ? ' selected' : ''}>${monthLabel(m)}</option>`).join('')}</select>
      </div>
      <div class="coverage"><span>📄 <b>${new Set(store.txns.map((t) => t.source).filter((s) => s && s !== 'manual')).size}</b> statement file${new Set(store.txns.map((t) => t.source).filter((s) => s && s !== 'manual')).size === 1 ? '' : 's'} imported · covering <b>${fmtDate(store.txns.reduce((m, t) => (t.date < m ? t.date : m), store.txns[0].date))}</b> → <b>${fmtDate(store.txns.reduce((m, t) => (t.date > m ? t.date : m), store.txns[0].date))}</b></span><button class="ghost" type="button" data-import>＋ Import another statement</button></div>
      <div class="tiles">
        <button type="button" class="card tile tile-debit" data-type="debit" title="See all payments"><div class="label">Paid</div><div class="value debit">${fmt(sum(debits))}</div><div class="sub">${debits.length} payment${debits.length === 1 ? '' : 's'}</div></button>
        <button type="button" class="card tile tile-credit" data-type="credit" title="See all money received"><div class="label">Received</div><div class="value credit">${fmt(sum(credits))}</div><div class="sub">${credits.length} credit${credits.length === 1 ? '' : 's'}</div></button>
        <div class="card tile"><div class="label">Biggest payment</div><div class="value">${biggest ? fmt(biggest.amount) : '—'}</div><div class="sub">${biggest ? esc(biggest.payee) + ' · ' + fmtDate(biggest.date) : ''}</div></div>
      </div>
      ${unc.length ? `<div class="banner"><span><b>${fmt(sum(unc))}</b> across <b>${uncPayees}</b> payee${uncPayees === 1 ? '' : 's'} isn’t categorised yet — tag them to see local stores, hotels, auto drivers and more.</span><button id="goTag" type="button">Tag payees</button></div>` : ''}
      ${savingsHTML(stats)}
      ${monthCheckHTML(stats)}
      <div class="cols" style="margin-top:14px">
        <div class="card"><h3>Where the money went</h3>
          <div class="bars">${byCat.length ? byCat.map(([c, v]) => `<button class="bar${c === UNC ? ' unc' : ''}" data-cat="${esc(c)}" title="See ${esc(c)} payments"><span class="name">${esc(c)}</span><span class="track"><span class="fill" style="width:${(v / byCat[0][1]) * 100}%"></span></span><span class="amt">${fmt0(v)}<span class="pct">${Math.round((v / totalSpent) * 100)}%</span></span></button>`).join('') : '<div class="empty-msg">No payments in this period.</div>'}</div>
        </div>
        <div class="card"><h3>Top payees</h3>
          <div class="bars">${top.length ? top.map((p) => `<div class="bar"><span class="name" title="${esc(p.name)}">${esc(p.name)}</span><span class="track"><span class="fill" style="width:${(p.total / maxP) * 100}%"></span></span><span class="amt">${fmt0(p.total)}<span class="pct">${p.n}×</span></span></div>`).join('') : '<div class="empty-msg">No payments in this period.</div>'}</div>
        </div>
      </div>
      <div class="cols" style="margin-top:14px">
        <div class="card"><h3>Money received</h3>
          <div class="bars">${recTop.length ? recTop.map((p) => `<div class="bar"><span class="name" title="${esc(p.name)}">${esc(p.name)}</span><span class="track"><span class="fill recd" style="width:${(p.total / maxR) * 100}%"></span></span><span class="amt credit">${fmt0(p.total)}<span class="pct">${p.n}×</span></span></div>`).join('') : '<div class="empty-msg">No money received in this period.</div>'}</div>
          ${recTop.length ? '<button type="button" class="ghost more" data-type="credit">See all received transactions</button>' : ''}
        </div>
        <div class="card"><h3>Paid vs received by month <span class="legend"><i class="dot paid"></i>Paid <i class="dot recd"></i>Received</span></h3>
          <div class="months">${monthly.map(([m, p, r]) => { const v = monthVerdict(m, stats); return `<button class="mcol${m === ui.month ? ' sel' : ''}" data-month="${m}" title="${monthLabel(m)} — paid ${fmt(p)}, received ${fmt(r)}${v ? (v.early ? '' : v.state === 'bad' ? ` — higher than usual (${chipText(v.pct)})` : v.state === 'good' ? ` — lower than usual (${chipText(v.pct)})` : ' — about usual') : ''}"><span class="mval debit">${fmt0(p)}</span><span class="mval credit">${fmt0(r)}</span><span class="mpair"><span class="mbar paid" style="height:${Math.max(2, (p / maxM) * 100)}px"></span><span class="mbar recd" style="height:${Math.max(2, (r / maxM) * 100)}px"></span></span><span class="mlab">${MON[+m.slice(5) - 1]} ’${m.slice(2, 4)}</span>${v && !v.early ? `<span class="mchip ${v.state}">${chipText(v.pct)}</span>` : '<span class="mchip none">–</span>'}</button>`; }).join('')}</div>
        </div>
      </div>`;
  }

  /* ---------------- transactions ---------------- */

  function filtered() {
    const q = ui.q.trim().toLowerCase();
    let list = store.txns.filter((t) => {
      if (ui.from && t.date < ui.from) return false;
      if (ui.to && t.date > ui.to) return false;
      if (ui.type !== 'all' && (t.type !== ui.type || isSelf(t))) return false;
      if (ui.mode !== 'all' && t.mode !== ui.mode) return false;
      if (ui.cat !== 'all' && catOf(t) !== ui.cat) return false;
      if (q && !(t.payee + ' ' + t.desc + ' ' + t.ref + ' ' + t.vpa).toLowerCase().includes(q)) return false;
      return true;
    });
    list = list.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    if (ui.sortDir === 'desc') list.reverse();
    return list;
  }

  function renderTransactions() {
    const catSel = $('#fCat');
    catSel.innerHTML = `<option value="all">All categories</option><option value="${UNC}">${UNC}</option><option value="${RECEIVED}">${RECEIVED}</option><option value="${SALARY}">${SALARY}</option><option value="${SELF}">${SELF}</option>` +
      allCats().filter((c) => c !== UNC && c !== RECEIVED && c !== SELF).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    catSel.value = ui.cat;
    if (catSel.value !== ui.cat) { ui.cat = 'all'; catSel.value = 'all'; }
    $('#fQ').value = ui.q; $('#fFrom').value = ui.from; $('#fTo').value = ui.to;
    $('#fType').value = ui.type; $('#fMode').value = ui.mode;

    const list = filtered();
    const paid = sum(list.filter((t) => t.type === 'debit' && !isSelf(t)));
    const rec = sum(list.filter((t) => t.type === 'credit' && !isSelf(t)));
    $('#txSummary').innerHTML = `${list.length} transaction${list.length === 1 ? '' : 's'} · Paid <b class="debit">${fmt(paid)}</b> · Received <b class="credit">${fmt(rec)}</b>`;
    if (!list.length) { $('#txList').innerHTML = `<div class="card empty-msg">${store.txns.length ? 'No transactions match these filters.' : 'No transactions yet. Import a statement to get started.'}</div>`; return; }
    const shown = list.slice(0, ui.limit);
    $('#txList').innerHTML = `<table class="tx"><thead><tr>
        <th><button type="button" id="sortDate" title="Change sort order">Date made ${ui.sortDir === 'desc' ? '↓' : '↑'}</button></th>
        <th>Payee</th><th>Category</th><th style="text-align:right">Amount</th><th></th></tr></thead><tbody>` +
      shown.map((t) => `<tr class="row-${isSelf(t) ? 'self' : t.type}">
        <td class="date">${fmtDate(t.date)}${t.time ? `<span class="time">${fmtTime(t.time)}</span>` : ''}</td>
        <td class="who"><span class="payee">${esc(t.payee)}</span>${t.mode === 'UPI' ? '<span class="badge">UPI</span>' : ''}<div class="desc" title="${esc(t.desc)}">${esc(t.desc)}</div></td>
        <td class="cat">${catSelect(t.payeeKey, catOf(t))}</td>
        <td class="amt ${isSelf(t) ? 'self' : t.type}">${isSelf(t) ? '' : t.type === 'debit' ? '−' : '+'}${fmt(t.amount)}<span class="pill ${isSelf(t) ? 'self' : t.type}">${isSelf(t) ? 'Own accounts' : t.type === 'debit' ? 'Paid' : 'Received'}</span></td>
        <td class="del"><button class="x" data-flip="${esc(t.id)}" title="Wrong? Mark as ${t.type === 'debit' ? 'received' : 'paid'}" aria-label="Switch between paid and received">⇄</button><button class="x" data-del="${esc(t.id)}" title="Delete" aria-label="Delete transaction">×</button></td></tr>`).join('') +
      '</tbody></table>' +
      (list.length > shown.length ? `<button class="ghost more" id="showMore" type="button">Show more (${list.length - shown.length} left)</button>` : '');
  }

  function catSelect(key, cur) {
    return `<select class="cat-select${cur === UNC ? ' unc' : ''}" data-key="${esc(key)}" aria-label="Category">${catOptions(cur)}</select>`;
  }

  /* ---------------- payees ---------------- */

  function renderPayees() {
    const groups = Array.from(groupBy(store.txns, (t) => t.payeeKey)).map(([key, a]) => {
      const debits = a.filter((t) => t.type === 'debit');
      const last = a.reduce((m, t) => (sortKey(t) > sortKey(m) ? t : m), a[0]);
      let cat = store.tags[key] || null;
      if (isSelf(a[0])) cat = SELF;
      else if (!cat) cat = debits.length ? (keywordCat(debits[0]) || UNC) : RECEIVED;
      return { key, name: last.payee, vpa: last.vpa, n: a.length, spent: sum(debits), recd: sum(a.filter((t) => t.type === 'credit')), last: last.date, cat, tagged: !!store.tags[key] };
    });
    let list = groups;
    const q = ui.pq.trim().toLowerCase();
    if (q) list = list.filter((g) => (g.name + ' ' + g.vpa).toLowerCase().includes(q));
    if (ui.untagged) list = list.filter((g) => g.cat === UNC);
    list.sort((a, b) => b.spent - a.spent || b.recd - a.recd);
    $('#pQ').value = ui.pq; $('#pUntagged').checked = ui.untagged;
    const shown = list.slice(0, ui.plimit);
    $('#payeeList').innerHTML = list.length ? `<table class="tx"><thead><tr><th>Payee</th><th>Payments</th><th style="text-align:right">Total paid</th><th>Last</th><th>Category</th></tr></thead><tbody>` +
      shown.map((g) => `<tr><td class="who"><span class="payee">${esc(g.name)}</span>${g.vpa ? `<div class="desc">${esc(g.vpa)}</div>` : ''}</td>
        <td>${g.n}</td><td class="amt">${g.spent ? fmt(g.spent) : (g.recd ? `<span class="credit">+${fmt(g.recd)}</span>` : '—')}</td><td class="date">${fmtDate(g.last)}</td>
        <td class="cat">${catSelect(g.key, g.cat)}</td></tr>`).join('') + '</tbody></table>' +
      (list.length > shown.length ? `<button class="ghost more" id="showMoreP" type="button">Show more (${list.length - shown.length} left)</button>` : '')
      : `<div class="card empty-msg">${store.txns.length ? (ui.untagged ? 'Everything is tagged. 🎉' : 'No payees match.') : 'No payees yet.'}</div>`;
  }

  /* ---------------- data tab ---------------- */

  function renderData() {
    const n = store.txns.length;
    const dates = store.txns.map((t) => t.date).sort();
    const cats = allCats();
    const sources = Array.from(groupBy(store.txns, (t) => t.source || 'unknown')).map(([name, a]) => {
      const ds = a.map((t) => t.date).sort();
      return { name, n: a.length, from: ds[0], to: ds[ds.length - 1] };
    }).sort((a, b) => b.to.localeCompare(a.to));
    $('#tab-data').innerHTML = `<div class="stack">
      <div class="card"><h3>Imported statements</h3>
        ${sources.length ? `<ul class="gaps">${sources.map((s) => `<li><b>${s.name === 'manual' ? 'Added manually' : esc(s.name)}</b> — ${s.n} transaction${s.n === 1 ? '' : 's'}, ${fmtDate(s.from)} → ${fmtDate(s.to)} <button class="ghost x-src" type="button" data-delsrc="${esc(s.name)}" title="Remove everything from this file">Remove</button></li>`).join('')}</ul>` : '<p class="note">Nothing imported yet.</p>'}
        <div class="btns"><button class="primary" type="button" data-import>＋ Import another statement</button></div>
        <p class="note">Importing the same payment twice never creates a duplicate, so overlapping months are safe.</p></div>
      <div class="card"><h3>Your data</h3>
        <dl class="kv"><dt>Transactions</dt><dd>${n}</dd><dt>Date range</dt><dd>${n ? fmtDate(dates[0]) + ' → ' + fmtDate(dates[n - 1]) : '—'}</dd><dt>Tagged payees</dt><dd>${Object.keys(store.tags).length}</dd><dt>Stored</dt><dd>Only in this browser on this device</dd></dl>
        <div class="btns"><button class="ghost" id="dExport" type="button"${n ? '' : ' disabled'}>Export CSV</button>
        <button class="ghost" id="dBackup" type="button"${n ? '' : ' disabled'}>Backup (JSON)</button>
        <button class="ghost" id="dRestore" type="button">Restore backup…</button>
        <button class="ghost danger" id="dClear" type="button"${n || Object.keys(store.tags).length ? '' : ' disabled'}>Delete everything</button></div>
        <p class="note">Clearing your browser’s site data erases the tracker. Make a backup now and then.</p></div>
      <div class="card"><h3>Categories</h3>
        <p class="note">Built-in suggestions use keywords like “restaurant” or “pharmacy”. Your own tags always win.</p>
        <div class="btns">${cats.map((c) => `<button class="ghost" data-delcat="${esc(c)}" title="Remove category">${esc(c)} ×</button>`).join('')}<button class="primary" id="dAddCat" type="button">+ Add category</button></div></div>
    </div>`;
  }

  const csvCell = (v) => {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas from untrusted statement text
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function exportCSV() {
    const head = ['Date', 'Time', 'Payee', 'Type', 'Amount', 'Category', 'Mode', 'UPI Ref', 'UPI ID', 'Description', 'Source'];
    const rows = store.txns.slice().sort((a, b) => sortKey(b).localeCompare(sortKey(a))).map((t) =>
      [t.date, t.time, t.payee, t.type === 'debit' ? 'Paid' : 'Received', t.amount.toFixed(2), catOf(t), t.mode, t.ref, t.vpa, t.desc, t.source].map(csvCell).join(','));
    download('upi-transactions-' + todayISO() + '.csv', '﻿' + head.join(',') + '\r\n' + rows.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function restoreFrom(text) {
    let j;
    try { j = JSON.parse(text); } catch (e) { toast('That file is not a valid backup.'); return; }
    if (!j || !Array.isArray(j.txns)) { toast('That file is not a valid UPI Tracker backup.'); return; }
    const have = new Set(store.txns.map((t) => t.id));
    let added = 0;
    const str = (v, n) => String(v == null ? '' : v).slice(0, n);
    for (const t of j.txns) {
      if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !(t.amount > 0) || (t.type !== 'debit' && t.type !== 'credit')) continue;
      const id = str(t.id, 40) || 'r' + Math.random().toString(36).slice(2);
      if (have.has(id)) continue;
      have.add(id);
      store.txns.push({
        id, date: t.date, time: /^\d{2}:\d{2}$/.test(t.time) ? t.time : '', desc: str(t.desc, 400), payee: str(t.payee, 80) || 'Unknown',
        payeeKey: str(t.payeeKey, 120) || UPIParser.payeeKeyOf(t.payee, t.vpa), vpa: str(t.vpa, 80), ref: str(t.ref, 40),
        amount: Math.round(+t.amount * 100) / 100, type: t.type, mode: t.mode === 'UPI' ? 'UPI' : 'Other', kind: str(t.kind, 12), source: str(t.source, 120),
      });
      added++;
    }
    if (j.tags && typeof j.tags === 'object') for (const [k, v] of Object.entries(j.tags)) if (typeof v === 'string' && !(k in store.tags)) store.tags[str(k, 120)] = str(v, 40);
    if (Array.isArray(j.categories)) j.categories.forEach((c) => { if (typeof c === 'string' && c.trim() && !allCats().includes(c.trim().slice(0, 40))) store.categories.push(c.trim().slice(0, 40)); });
    if (j.savings && typeof j.savings === 'object') {
      for (const [k, v] of Object.entries(j.savings)) {
        if (!(k in store.savings) && v && typeof v.amount === 'number' && v.amount >= 0) store.savings[str(k, 40)] = { amount: v.amount, skipped: !!v.skipped, at: str(v.at, 10) };
      }
    }
    if (j.settings && [10, 15, 25].includes(j.settings.threshold)) store.settings.threshold = j.settings.threshold;
    save(); renderAll();
    toast(`Restored ${added} transaction${added === 1 ? '' : 's'}.`);
  }

  /* ---------------- manual add ---------------- */

  function openAdd() {
    $('#addForm').reset();
    $('#aDate').value = todayISO();
    $('#aDate').max = todayISO();
    $('#aCat').innerHTML = catOptions('', { auto: true, hideReceived: true, noNew: true });
    $('#addDlg').showModal();
  }

  /* ---------------- events ---------------- */

  function wire() {
    const fileInput = $('#file');
    const pick = () => fileInput.click();
    $('#btnImport').addEventListener('click', pick);
    $('#btnImport2').addEventListener('click', pick);
    $('#dropzone').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { const f = Array.from(fileInput.files); fileInput.value = ''; handleFiles(f); });
    $('#btnAdd').addEventListener('click', openAdd);
    document.addEventListener('click', (e) => { if (e.target.closest('[data-import]')) pick(); }); // any "Import more" button

    // drag & drop anywhere
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; $('#dragVeil').hidden = false; });
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) $('#dragVeil').hidden = true; });
    window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('#dragVeil').hidden = true; handleFiles(e.dataTransfer.files); });

    $$('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    $$('dialog [data-cancel]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close('cancel')));

    // swap paid/received for one file in the import preview
    $('#importBody').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-swap]');
      if (!cb || !pending) return;
      pending.results[+cb.dataset.swap].swap = cb.checked;
      showImportPreview(pending.results);
    });

    // import confirm
    $('#importDlg').addEventListener('close', () => {
      const rv = $('#importDlg').returnValue;
      if ((rv !== 'ok' && rv !== 'more') || !pending) { pending = null; return; }
      const have = new Set(store.txns.map((t) => t.id));
      const add = pending.newTxns.filter((t) => !have.has(t.id));
      store.txns.push(...add);
      pending = null;
      save(); ui.limit = 150;
      renderAll();
      toast(`Added ${add.length} transaction${add.length === 1 ? '' : 's'}.` + (rv === 'more' ? ' Pick the next statement…' : ''));
      if (rv === 'more') $('#file').click();
      else if (ui.tab !== 'overview') setTab('overview');
    });

    // overview
    $('#tab-overview').addEventListener('change', (e) => {
      if (e.target.id === 'ovMonth') { ui.month = e.target.value; renderOverview(); }
      else if (e.target.id === 'mcMonth') { ui.checkMonth = e.target.value; renderOverview(); }
      else if (e.target.id === 'mcThr') { store.settings.threshold = +e.target.value; save(); renderOverview(); }
    });
    $('#tab-overview').addEventListener('click', (e) => {
      // salary & savings plan
      const saveCard = e.target.closest('.save[data-id]');
      const amtBtn = e.target.closest('[data-saveamt]');
      if (amtBtn) { $('#saveAmt').value = amtBtn.dataset.saveamt; return; }
      if (e.target.closest('#saveSet') && saveCard) {
        const amount = Math.round(parseFloat($('#saveAmt').value) * 100) / 100;
        const sal = +saveCard.dataset.sal;
        if (!(amount > 0) || amount > sal) { toast('Enter an amount between ₹1 and your salary.'); return; }
        store.savings[saveCard.dataset.id] = { amount, skipped: false, at: todayISO() };
        save(); renderOverview(); toast(`${fmt0(amount)} set aside. Spend the rest wisely!`); return;
      }
      if (e.target.closest('#saveSkip') && saveCard) { store.savings[saveCard.dataset.id] = { amount: 0, skipped: true, at: todayISO() }; save(); renderOverview(); return; }
      const chg = e.target.closest('[data-savechg]');
      if (chg) { delete store.savings[chg.dataset.savechg]; save(); renderOverview(); return; }
      const yes = e.target.closest('[data-salyes]');
      if (yes) { store.tags[yes.dataset.salyes] = SALARY; save(); renderAll(); toast('Marked as your salary.'); return; }
      const no = e.target.closest('[data-salno]');
      if (no) { store.settings.notSalary[no.dataset.salno] = true; save(); renderOverview(); return; }
      if (e.target.closest('#goTag')) { ui.untagged = true; ui.pq = ''; setTab('payees'); return; }
      const ty = e.target.closest('[data-type]');
      if (ty) {
        Object.assign(ui, { type: ty.dataset.type, cat: 'all', q: '', mode: 'all', limit: 150 });
        if (ui.month === 'all') { ui.from = ''; ui.to = ''; } else [ui.from, ui.to] = monthRange(ui.month);
        setTab('transactions'); return;
      }
      const bar = e.target.closest('[data-cat]');
      if (bar) {
        ui.cat = bar.dataset.cat; ui.q = ''; ui.type = 'debit'; ui.mode = 'all'; ui.limit = 150;
        if (ui.month === 'all') { ui.from = ''; ui.to = ''; } else [ui.from, ui.to] = monthRange(ui.month);
        setTab('transactions'); return;
      }
      const mc = e.target.closest('[data-month]');
      if (mc) { ui.month = ui.month === mc.dataset.month ? 'all' : mc.dataset.month; renderOverview(); }
    });

    // transactions filters
    const refilter = () => { ui.limit = 150; renderTransactions(); };
    $('#fQ').addEventListener('input', (e) => { ui.q = e.target.value; refilter(); $('#fQ').focus(); });
    $('#fFrom').addEventListener('change', (e) => { ui.from = e.target.value; refilter(); });
    $('#fTo').addEventListener('change', (e) => { ui.to = e.target.value; refilter(); });
    $('#fCat').addEventListener('change', (e) => { ui.cat = e.target.value; refilter(); });
    $('#fType').addEventListener('change', (e) => { ui.type = e.target.value; refilter(); });
    $('#fMode').addEventListener('change', (e) => { ui.mode = e.target.value; refilter(); });
    $('#fReset').addEventListener('click', () => { Object.assign(ui, { q: '', from: '', to: '', cat: 'all', type: 'all', mode: 'all', limit: 150 }); renderTransactions(); });
    $('#txList').addEventListener('click', (e) => {
      if (e.target.closest('#sortDate')) { ui.sortDir = ui.sortDir === 'desc' ? 'asc' : 'desc'; renderTransactions(); }
      else if (e.target.closest('#showMore')) { ui.limit += 150; renderTransactions(); }
      else {
        const flip = e.target.closest('[data-flip]');
        if (flip) {
          const t = store.txns.find((x) => x.id === flip.dataset.flip);
          if (t) { t.type = t.type === 'debit' ? 'credit' : 'debit'; save(); renderAll(); toast(`Marked as ${t.type === 'debit' ? 'paid' : 'received'}.`); }
          return;
        }
        const del = e.target.closest('[data-del]');
        if (del && confirm('Delete this transaction?')) { store.txns = store.txns.filter((t) => t.id !== del.dataset.del); save(); renderAll(); toast('Deleted.'); }
      }
    });
    const onCat = (e) => { const s = e.target.closest('select[data-key]'); if (s) tagPayee(s.dataset.key, s.value); };
    $('#txList').addEventListener('change', onCat);
    $('#payeeList').addEventListener('change', onCat);
    $('#payeeList').addEventListener('click', (e) => { if (e.target.closest('#showMoreP')) { ui.plimit += 100; renderPayees(); } });

    // payees
    $('#pQ').addEventListener('input', (e) => { ui.pq = e.target.value; ui.plimit = 100; renderPayees(); $('#pQ').focus(); });
    $('#pUntagged').addEventListener('change', (e) => { ui.untagged = e.target.checked; ui.plimit = 100; renderPayees(); });

    // data
    $('#tab-data').addEventListener('click', (e) => {
      const id = (e.target.closest('button') || {}).id;
      const dc = e.target.closest('[data-delcat]');
      const ds = e.target.closest('[data-delsrc]');
      if (ds) {
        const src = ds.dataset.delsrc;
        const n = store.txns.filter((t) => (t.source || 'unknown') === src).length;
        if (confirm(`Remove all ${n} transaction${n === 1 ? '' : 's'} that came from “${src}”? Your tags and categories stay.`)) {
          store.txns = store.txns.filter((t) => (t.source || 'unknown') !== src);
          save(); renderAll(); toast('Removed.');
        }
        return;
      }
      if (id === 'dExport') exportCSV();
      else if (id === 'dBackup') download('upi-tracker-backup-' + todayISO() + '.json', JSON.stringify(store), 'application/json');
      else if (id === 'dRestore') $('#restoreFile').click();
      else if (id === 'dClear') {
        if (confirm('Delete ALL transactions, tags and categories from this browser? This cannot be undone. (Tip: make a backup first.)')) {
          store = emptyStore(); save(); ui.month = 'all'; renderAll(); toast('All data deleted.');
        }
      } else if (id === 'dAddCat') {
        const name = (prompt('New category name:') || '').trim().slice(0, 40);
        if (name && !allCats().some((c) => c.toLowerCase() === name.toLowerCase())) { store.categories.push(name); save(); renderAll(); toast('Added “' + name + '”.'); }
      } else if (dc) {
        const c = dc.dataset.delcat;
        if (confirm(`Remove the category “${c}”? Payees tagged with it go back to Uncategorised.`)) {
          store.categories = store.categories.filter((x) => x !== c);
          for (const k of Object.keys(store.tags)) if (store.tags[k] === c) delete store.tags[k];
          if (ui.cat === c) ui.cat = 'all';
          save(); renderAll();
        }
      }
    });
    $('#restoreFile').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = '';
      if (f) restoreFrom(await f.text());
    });

    // manual add
    $('#addForm').addEventListener('submit', (e) => {
      const dlg = $('#addDlg');
      const date = $('#aDate').value;
      const payee = $('#aPayee').value.trim();
      const amount = parseFloat($('#aAmount').value);
      if (!date || !payee || !(amount > 0)) { e.preventDefault(); toast('Date, payee and amount are required.'); return; }
      const type = $('#aType').value;
      const note = $('#aNote').value.trim();
      const key = UPIParser.payeeKeyOf(payee, '');
      store.txns.push({
        id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date, time: $('#aTime').value || '', desc: note ? 'Manual · ' + note : 'Manual entry',
        payee, payeeKey: key, vpa: '', ref: '', amount: Math.round(amount * 100) / 100, type, mode: 'Other', kind: '', source: 'manual',
      });
      const cat = $('#aCat').value;
      if (cat) store.tags[key] = cat;
      save(); renderAll(); toast('Saved.');
    });
  }

  wire();
  setTab('overview');
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.__upi = { get store() { return store; }, catOf }; // handy for debugging in the console
})();

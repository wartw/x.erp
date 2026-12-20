'use strict';
// Year / quarter archiving (fork addition, see AGENTS.md and docs/archive.md).
// Settled history older than the previous year moves from the main database to archive/<year>.db, so
// everyday reads stay small. Rules that keep the main database correct:
// - Only settled documents move (orders fully paid and finished, returns fully refunded, payments fully
//   applied, stock documents in force or voided); anything open stays.
// - Documents that reference each other (by id or number) move together or not at all, and nothing that
//   is still referenced from the main database (any other collection or table) moves.
// - Account balances keep their value: each account records the archived net amount per currency in
//   `archiveCarry`, which both balance formulas add. Stock reports keep the last unit cost through a
//   zero-quantity stock log of kind 归档结转.
// - Documents are moved with plain SQL, below the put/del hooks: archiving is not a deletion, so the
//   general ledger, open API and other listeners must not see one.
// - A complete backup is taken before every run and before every undo; only the latest run can be undone.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const HIST = ['sales', 'purchases', 'salesReturns', 'purchaseReturns', 'stockDocs', 'stockLogs', 'finance', 'acctTransfers', 'partyPayments'];
// General-ledger records stay in the main database and keep their own copy of the source (first version
// does not archive the ledger), so they do not hold documents back.
const LEDGER = new Set(['glEvents', 'glVouchers', 'glMappings', 'glBooks', 'glSubjects', 'glPeriods']);
const MASTER = ['products', 'customers', 'suppliers', 'warehouses', 'accounts', 'employees', 'projects'];
// Tables whose contents never reference documents or are ours.
const SKIP_TABLES = new Set(['docs', 'doc_changes', 'sessions', 'audit', 'images', 'meta', 'users', 'sqlite_sequence', 'roles']);
const PERIOD_RE = /^(\d{4})(?:-Q([1-4]))?$/;

class ArchiveError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

function periodRange(period) {
  const m = PERIOD_RE.exec(String(period || ''));
  if (!m) throw new ArchiveError('期间格式不正确，例如 2024 或 2024-Q1');
  const y = +m[1], q = m[2] ? +m[2] : 0;
  const pad = n => String(n).padStart(2, '0');
  const start = q ? `${y}-${pad(q * 3 - 2)}-01` : `${y}-01-01`;
  const endMonth = q ? q * 3 : 12, endDay = new Date(Date.UTC(y, endMonth, 0)).getUTCDate();
  return { year: y, quarter: q, start, end: `${y}-${pad(endMonth)}-${pad(endDay)}` };
}

function createArchive({ db, dataDir, getMeta, setMeta, uid, log, today, round2, orderTotal, ppRemaining, financeCurrency, convertToCny, snapshot, backupDir, baseCurrency = () => 'CNY' }) {
  const dir = path.join(dataDir, 'archive');
  const runs = () => getMeta('archiveRuns', []);
  const S = {
    all: db.prepare('SELECT col, id, data FROM docs'),
    del: db.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
    ins: db.prepare('INSERT OR REPLACE INTO docs (col, id, data, updated_at) VALUES (?, ?, ?, ?)'),
    get: db.prepare('SELECT data FROM docs WHERE col = ? AND id = ?'),
    upd: db.prepare('UPDATE docs SET data = ? WHERE col = ? AND id = ?')
  };
  const unpaid = (o, key) => round2(orderTotal(o) - (+o[key] || 0));
  const RULES = {
    sales: o => o.status === '已作废' || (o.status === '已完成' && unpaid(o, 'received') <= 0.005),
    purchases: o => o.status === '已作废' || (o.status === '已入库' && unpaid(o, 'paid') <= 0.005),
    salesReturns: o => o.status === '已作废' || (o.status === '已入库' && unpaid(o, 'refunded') <= 0.005),
    purchaseReturns: o => o.status === '已作废' || (o.status === '已出库' && unpaid(o, 'refunded') <= 0.005),
    stockDocs: o => o.status === '正常' || o.status === '已作废',
    stockLogs: o => o.kind !== '归档结转',  // carry-forward markers stay in the main database
    finance: () => true,
    acctTransfers: () => true,
    partyPayments: o => ppRemaining(o) <= 0.005
  };
  const archiveFile = year => path.join(dir, year + '.db');
  function openYear(year, create = false) {
    const f = archiveFile(year);
    if (!create && !fs.existsSync(f)) return null;
    fs.mkdirSync(dir, { recursive: true });
    const a = new DatabaseSync(f);
    a.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT, date TEXT, run_id TEXT NOT NULL, PRIMARY KEY (col, id));
      CREATE INDEX IF NOT EXISTS docs_col_date ON docs (col, date);
      CREATE INDEX IF NOT EXISTS docs_run ON docs (run_id);`);
    return a;
  }
  const years = () => fs.existsSync(dir) ? fs.readdirSync(dir).map(n => /^(\d{4})\.db$/.exec(n)?.[1]).filter(Boolean).sort().reverse() : [];
  // The earliest date that must stay in the main database: January 1 of the previous year.
  const keepFrom = () => (+today().slice(0, 4) - 1) + '-01-01';
  // Fork (req 13): the distinct years that actually hold archivable (pre-keepFrom) history in the
  // main DB, so the UI offers real years instead of a fixed guessed list.
  function archivableYears() {
    const cut = keepFrom().slice(0, 4), set = new Set();
    for (const row of S.all.iterate()) {
      if (!HIST.includes(row.col)) continue;
      let d = ''; try { d = JSON.parse(row.data).date || ''; } catch (e) {}
      const y = String(d).slice(0, 4);
      if (/^\d{4}$/.test(y) && y < cut) set.add(y);
    }
    return [...set].sort().reverse();
  }

  // Walk every string in a value.
  function strings(v, out) {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) for (const x of v) strings(x, out);
    else if (v && typeof v === 'object') for (const k in v) strings(v[k], out);
    return out;
  }

  // Which documents a run for `period` would move, and why the others stay.
  function plan(period) {
    const r = periodRange(period);
    if (r.end >= keepFrom()) throw new ArchiveError(`只能归档 ${keepFrom()} 以前的期间（主库保留当年与前一年）`);
    const rows = S.all.all(), nodes = [], idx = new Map(), byNo = new Map(), master = new Set();
    const parsed = rows.map(row => ({ ...row, o: JSON.parse(row.data) }));
    for (const p of parsed) {
      if (HIST.includes(p.col)) {
        const i = nodes.push(p) - 1; idx.set(p.id, i);
        if (typeof p.o.no === 'string' && p.o.no) { if (byNo.has(p.o.no)) byNo.set(p.o.no, -1); else byNo.set(p.o.no, i); }
      } else if (MASTER.includes(p.col)) master.add(p.id);
    }
    const parent = nodes.map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
    const lookup = s => { const i = idx.get(s); if (i !== undefined) return i; const j = byNo.get(s); return j >= 0 ? j : undefined; };
    const pinned = new Set();
    for (const p of parsed) {
      if (LEDGER.has(p.col)) continue;
      const self = HIST.includes(p.col) ? idx.get(p.id) : undefined;
      for (const s of strings(p.o, [])) {
        const t = lookup(s);
        if (t === undefined || t === self) continue;
        if (self !== undefined) union(self, t); else pinned.add(t);
      }
    }
    // Other tables (cost layers, open API orders, e-commerce links, projects, ...).
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      if (SKIP_TABLES.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      for (const row of db.prepare(`SELECT * FROM ${name}`).iterate()) for (const v of Object.values(row)) if (typeof v === 'string') { const t = lookup(v); if (t !== undefined) pinned.add(t); }
    }
    const bad = new Set(), reasons = { open: 0, later: 0, referenced: 0 };
    nodes.forEach((p, i) => {
      const d = p.o.date || '';
      if (!d || d > r.end) { bad.add(find(i)); return; }
      if (!RULES[p.col](p.o)) bad.add(find(i));
    });
    for (const t of pinned) bad.add(find(t));
    const chosen = [], counts = {};
    nodes.forEach((p, i) => {
      if (!bad.has(find(i))) { chosen.push(p); counts[p.col] = (counts[p.col] || 0) + 1; return; }
      const d = p.o.date || '';
      if (d && d >= r.start && d <= r.end) {
        if (!RULES[p.col](p.o)) reasons.open++; else if (pinned.has(i)) reasons.referenced++; else reasons.later++;
      }
    });
    // Carry-forward: account balances per currency, last unit cost per product, master data still used.
    const carry = {}, lastCost = new Map(), refs = new Set();
    const add = (acct, cur, v) => { if (!acct || !v) return; const a = carry[acct] || (carry[acct] = {}); a[cur] = round2((a[cur] || 0) + v); };
    for (const p of chosen) {
      const o = p.o;
      if (p.col === 'finance' && !o.nonCash && o.category !== '固定资产折旧') add(o.account, financeCurrency(o), (o.type === 'income' ? 1 : -1) * (+o.amount || 0));
      if (p.col === 'acctTransfers') { const b = baseCurrency(); add(o.to, b, +o.amount || 0); add(o.from, b, -(+o.amount || 0)); }
      if (p.col === 'stockLogs' && o.costAfter != null && o.productId) {
        const k = (o.date || '') + (o.time || '') + o.id, prev = lastCost.get(o.productId);
        if (!prev || k > prev.k) lastCost.set(o.productId, { k, costAfter: o.costAfter });
      }
      for (const s of strings(o, [])) if (master.has(s)) refs.add(s);
    }
    return { period: r, chosen, counts, total: chosen.length, kept: reasons, carry, lastCost, refs: [...refs] };
  }
  const summary = p => ({ period: p.period, counts: p.counts, total: p.total, kept: p.kept, carry: p.carry, products: p.lastCost.size });

  let busy = false;
  async function run(period, user) {
    if (busy) throw new ArchiveError('归档正在进行，请稍后再试', 409);
    busy = true;
    try {
      const first = plan(period);
      if (!first.total) throw new ArchiveError('这个期间没有可以归档的单据');
      fs.mkdirSync(backupDir, { recursive: true });
      const backup = path.join(backupDir, `pre-archive-${period}-${Date.now()}.db`);
      await snapshot(backup);
      const p = plan(period);  // again: data may have changed during the backup
      const id = 'ar' + uid(), at = new Date().toISOString(), byYear = new Map();
      for (const d of p.chosen) { const y = (d.o.date || '').slice(0, 4); (byYear.get(y) || byYear.set(y, []).get(y)).push(d); }
      // 1) Copy into the yearly archive files (each its own transaction).
      const written = [];
      try {
        for (const [y, list] of byYear) {
          const a = openYear(y, true); written.push(y);
          try {
            const ins = a.prepare('INSERT OR REPLACE INTO docs (col, id, data, updated_at, date, run_id) VALUES (?, ?, ?, ?, ?, ?)');
            a.exec('BEGIN'); for (const d of list) ins.run(d.col, d.id, d.data, at, d.o.date || '', id); a.exec('COMMIT');
          } finally { a.close(); }
        }
        // 2) Remove from the main database and apply the carry-forward, atomically.
        const logIds = [], carryApplied = {};
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const d of p.chosen) S.del.run(d.col, d.id);
          for (const [acct, cur] of Object.entries(p.carry)) {
            const row = S.get.get('accounts', acct); if (!row) continue;
            const a = JSON.parse(row.data), c = { ...(a.archiveCarry || {}) };
            for (const [k, v] of Object.entries(cur)) c[k] = round2((c[k] || 0) + v);
            a.archiveCarry = c; S.upd.run(JSON.stringify(a), 'accounts', acct); carryApplied[acct] = cur;
          }
          for (const [productId, { costAfter }] of p.lastCost) {
            const l = { id: uid(), date: p.period.end, time: '23:59', productId, kind: '归档结转', qty: 0, ref: '', note: '归档 ' + period, operator: user, costAfter, archiveRun: id };
            S.ins.run('stockLogs', l.id, JSON.stringify(l), at); logIds.push(l.id);
          }
          setMeta('archiveRuns', [...runs(), { id, period, at, user, counts: p.counts, years: [...byYear.keys()], carry: carryApplied, logIds, refs: p.refs, backup }]);
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
      } catch (e) {
        for (const y of written) { const a = openYear(y); if (a) try { a.prepare('DELETE FROM docs WHERE run_id = ?').run(id); } finally { a.close(); } }
        throw e;
      }
      log(`归档完成：${period}，${p.total} 张单据，备份 ${backup}`);
      return { id, ...summary(p), backup };
    } finally { busy = false; }
  }

  async function undo(runId, user) {
    if (busy) throw new ArchiveError('归档正在进行，请稍后再试', 409);
    const list = runs(), last = list[list.length - 1];
    if (!last || last.id !== runId) throw new ArchiveError('只能撤销最近一次归档', 409);
    busy = true;
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      const backup = path.join(backupDir, `pre-unarchive-${last.period}-${Date.now()}.db`);
      await snapshot(backup);
      const back = [];
      for (const y of last.years) { const a = openYear(y); if (a) try { back.push(...a.prepare('SELECT col, id, data, updated_at FROM docs WHERE run_id = ?').all(runId)); } finally { a.close(); } }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const d of back) S.ins.run(d.col, d.id, d.data, d.updated_at);
        for (const id of last.logIds || []) S.del.run('stockLogs', id);
        for (const [acct, cur] of Object.entries(last.carry || {})) {
          const row = S.get.get('accounts', acct); if (!row) continue;
          const a = JSON.parse(row.data), c = { ...(a.archiveCarry || {}) };
          for (const [k, v] of Object.entries(cur)) { c[k] = round2((c[k] || 0) - v); if (Math.abs(c[k]) < 0.005) delete c[k]; }
          if (Object.keys(c).length) a.archiveCarry = c; else delete a.archiveCarry;
          S.upd.run(JSON.stringify(a), 'accounts', acct);
        }
        setMeta('archiveRuns', list.slice(0, -1));
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
      for (const y of last.years) {
        const a = openYear(y); if (!a) continue;
        let left = 0;
        try { a.prepare('DELETE FROM docs WHERE run_id = ?').run(runId); left = a.prepare('SELECT COUNT(*) n FROM docs').get().n; } finally { a.close(); }
        if (!left) for (const x of ['', '-wal', '-shm']) fs.rmSync(archiveFile(y) + x, { force: true });
      }
      log(`已撤销归档：${last.period}，恢复 ${back.length} 张单据，备份 ${backup}`);
      return { ok: true, restored: back.length, backup, by: user };
    } finally { busy = false; }
  }

  // Master data (products, customers, accounts, ...) used by archived documents must not be deleted.
  const references = id => runs().some(r => (r.refs || []).includes(id));

  // Read-only access for the history page.
  function query(year, { col, q = '', from = '', to = '', page = 1, size = 50 } = {}) {
    if (!/^\d{4}$/.test(String(year))) throw new ArchiveError('年份不正确');
    if (!HIST.includes(col)) throw new ArchiveError('不支持的单据类型');
    const a = openYear(year); if (!a) return { total: 0, rows: [] };
    try {
      const where = ['col = ?'], args = [col];
      if (from) { where.push('date >= ?'); args.push(String(from)); }
      if (to) { where.push('date <= ?'); args.push(String(to)); }
      if (q) { where.push("data LIKE ? ESCAPE '\\'"); args.push('%' + String(q).slice(0, 100).replace(/[\\%_]/g, c => '\\' + c) + '%'); }
      const w = where.join(' AND ');
      const total = a.prepare(`SELECT COUNT(*) n FROM docs WHERE ${w}`).get(...args).n;
      size = Math.max(1, Math.min(20000, +size || 50)); page = Math.max(1, +page || 1);
      const rows = a.prepare(`SELECT data FROM docs WHERE ${w} ORDER BY date DESC, id LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size).map(r => JSON.parse(r.data));
      return { total, page, size, rows };
    } finally { a.close(); }
  }
  function getDoc(year, col, id) {
    const a = /^\d{4}$/.test(String(year)) ? openYear(year) : null; if (!a) throw new ArchiveError('归档不存在', 404);
    try { const r = a.prepare('SELECT data FROM docs WHERE col = ? AND id = ?').get(String(col), String(id)); if (!r) throw new ArchiveError('单据不存在', 404); return JSON.parse(r.data); } finally { a.close(); }
  }
  // Monthly totals of an archived year (amounts in CNY).
  function report(year) {
    const a = /^\d{4}$/.test(String(year)) ? openYear(year) : null; if (!a) throw new ArchiveError('归档不存在', 404);
    const months = {};
    const m = d => (months[d.slice(0, 7)] ||= { month: d.slice(0, 7), sales: 0, salesCount: 0, salesReturns: 0, purchases: 0, purchaseCount: 0, purchaseReturns: 0, income: 0, expense: 0 });
    try {
      for (const r of a.prepare("SELECT col, data, date FROM docs WHERE col IN ('sales','salesReturns','purchases','purchaseReturns','finance')").iterate()) {
        const o = JSON.parse(r.data); if (!r.date || o.status === '已作废') continue;
        const x = m(r.date);
        if (r.col === 'sales') { x.sales += convertToCny(orderTotal(o), o.currency || baseCurrency()); x.salesCount++; }
        else if (r.col === 'salesReturns') x.salesReturns += convertToCny(orderTotal(o), o.currency || baseCurrency());
        else if (r.col === 'purchases') { x.purchases += orderTotal(o); x.purchaseCount++; }
        else if (r.col === 'purchaseReturns') x.purchaseReturns += orderTotal(o);
        else if (!o.nonCash) x[o.type === 'income' ? 'income' : 'expense'] += convertToCny(+o.amount || 0, financeCurrency(o));
      }
    } finally { a.close(); }
    return Object.values(months).sort((p, q) => p.month.localeCompare(q.month)).map(x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' && !k.endsWith('Count') ? round2(v) : v])));
  }
  function overview() {
    return { keepFrom: keepFrom(), archivableYears: archivableYears(), runs: runs().map(({ refs, ...r }) => r), years: years().map(y => {
      const a = openYear(y); if (!a) return { year: y, counts: {} };
      try { return { year: y, counts: Object.fromEntries(a.prepare('SELECT col, COUNT(*) n FROM docs GROUP BY col').all().map(r => [r.col, r.n])) }; } finally { a.close(); }
    }) };
  }
  // ---- Backup and restore of the archive files ----
  // A version token per year changes only when a run or an undo touches that year.
  const yearToken = y => runs().filter(r => (r.years || []).includes(y)).map(r => r.id).join(',');
  function backupFiles() {
    return years().map(y => ({ name: 'archive-' + y, token: yearToken(y) || 'empty', make: dst => { const a = openYear(y); try { a.prepare('VACUUM INTO ?').run(dst); } finally { a.close(); } } }));
  }
  // After the main database was restored: archive rows of runs the restored database does not know
  // are dropped (at backup time those documents were still in the main database), and years whose
  // rows are missing are reported so the caller can fetch them.
  function reconcile() {
    const keep = new Set(runs().map(r => r.id)), missing = new Set();
    for (const y of years()) {
      const a = openYear(y); let left = 0;
      try {
        for (const { run_id } of a.prepare('SELECT DISTINCT run_id FROM docs').all()) if (!keep.has(run_id)) a.prepare('DELETE FROM docs WHERE run_id = ?').run(run_id);
        left = a.prepare('SELECT COUNT(*) n FROM docs').get().n;
      } finally { a.close(); }
      if (!left) for (const x of ['', '-wal', '-shm']) fs.rmSync(archiveFile(y) + x, { force: true });
    }
    for (const r of runs()) for (const y of r.years || []) {
      const a = openYear(y);
      if (!a) { missing.add(y); continue; }
      try { if (!a.prepare('SELECT 1 FROM docs WHERE run_id = ? LIMIT 1').get(r.id)) missing.add(y); } finally { a.close(); }
    }
    return { missing: [...missing].sort() };
  }
  // Merge the rows of known runs from a fetched archive file (plain SQLite) into the local one.
  function importYear(file, year) {
    if (!/^\d{4}$/.test(String(year))) throw new ArchiveError('年份不正确');
    const keep = new Set(runs().map(r => r.id)), src = new DatabaseSync(file, { readOnly: true }), dst = openYear(year, true);
    let n = 0;
    try {
      const ins = dst.prepare('INSERT OR IGNORE INTO docs (col, id, data, updated_at, date, run_id) VALUES (?, ?, ?, ?, ?, ?)');
      dst.exec('BEGIN');
      for (const r of src.prepare('SELECT col, id, data, updated_at, date, run_id FROM docs').iterate()) if (keep.has(r.run_id)) n += Number(ins.run(r.col, r.id, r.data, r.updated_at, r.date, r.run_id).changes);
      dst.exec('COMMIT');
    } finally { src.close(); dst.close(); }
    return n;
  }
  // Rewrite every archived document with fn(object) -> true when changed (used to relabel the base currency).
  function rewriteAll(fn) {
    let n = 0;
    for (const y of years()) {
      const a = openYear(y);
      try {
        const upd = a.prepare('UPDATE docs SET data = ? WHERE col = ? AND id = ?');
        a.exec('BEGIN');
        for (const r of a.prepare('SELECT col, id, data FROM docs').all()) { const o = JSON.parse(r.data); if (fn(o)) { upd.run(JSON.stringify(o), r.col, r.id); n++; } }
        a.exec('COMMIT');
      } finally { a.close(); }
    }
    return n;
  }
  return { rewriteAll, plan: period => summary(plan(period)), run, undo, references, query, getDoc, report, overview, backupFiles, reconcile, importYear, HIST, ArchiveError };
}

module.exports = { createArchive, periodRange, HIST, ArchiveError };

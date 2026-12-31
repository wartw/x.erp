'use strict';
// Fork: product categories are stored as records { id, name, parentId } (meta key "categoryTree"), and a
// product points at its category with product.categoryId. The hierarchy lives in parentId, never in the
// name: a name holds no "/" and no level markers.
// product.category and settings.categories keep the slash path ("Drinks/Tea") as a generated copy, because
// reports, filters, exports, the scanner app and the original author's code read it. The hooks below keep
// the tree and the copy in step whichever side writes. See docs/categories.md.
const MAX_DEPTH = 3, MAX_NAME = 40, MAX_NODES = 1000, KEY = 'categoryTree';
const CTRL = /[\x00-\x1f\x7f]/;
const LEGACY_SEP = /\s*[／\\>＞]\s*/;

class TreeError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

function cleanName(raw) {
  if (typeof raw !== 'string' || CTRL.test(raw) || !raw.trim()) throw new TreeError('分类名称不能为空');
  const name = raw.trim();
  if (name.length > MAX_NAME) throw new TreeError('分类名称最多 40 字');
  if (name.includes('/')) throw new TreeError('分类名称不能含有「/」，下一级请用「新增子分类」');
  return name;
}
// "A / B / C" -> ['A','B','C'] when it is a valid path of at most three levels, otherwise null.
function splitPath(value) {
  if (typeof value !== 'string' || CTRL.test(value)) return null;
  const parts = value.trim().split('/').map(x => x.trim());
  if (!parts[0] || parts.length > MAX_DEPTH || parts.some(x => !x || x.length > MAX_NAME)) return null;
  return parts;
}

class Tree {
  constructor(nodes = []) {
    this.nodes = []; this.byId = new Map(); this.kids = new Map(); this.byPath = new Map(); this.byLeaf = new Map();
    const seen = new Set(), pending = nodes.filter(n => n && typeof n.id === 'string' && n.id && typeof n.name === 'string');
    // Parents first; drop broken rows (unknown parent, loops, too deep, bad or duplicate names).
    for (let pass = 0; pass <= MAX_DEPTH && pending.length; pass++) {
      for (let i = 0; i < pending.length; i++) {
        const n = pending[i], pid = typeof n.parentId === 'string' ? n.parentId : '';
        if (pid && !this.byId.has(pid)) continue;
        pending.splice(i--, 1);
        if (seen.has(n.id)) continue;
        let name; try { name = cleanName(n.name); } catch { continue; }
        if ((pid ? this.depth(pid) : 0) >= MAX_DEPTH || this.child(pid, name)) continue;
        seen.add(n.id); this._add({ id: n.id, name, parentId: pid });
      }
    }
  }
  _add(n) {
    this.nodes.push(n); this.byId.set(n.id, n);
    if (!this.kids.has(n.parentId)) this.kids.set(n.parentId, []);
    this.kids.get(n.parentId).push(n.id);
    const p = this.path(n.id); this.byPath.set(p, n.id);
    if (n.parentId) { if (!this.byLeaf.has(n.name)) this.byLeaf.set(n.name, []); this.byLeaf.get(n.name).push(n.id); }
    return n;
  }
  has(id) { return !!id && this.byId.has(id); }
  depth(id) { let d = 0; for (let n = this.byId.get(id); n && d <= MAX_DEPTH + 1; n = this.byId.get(n.parentId)) d++; return d; }
  path(id) { const out = []; for (let n = this.byId.get(id); n && out.length <= MAX_DEPTH; n = this.byId.get(n.parentId)) out.unshift(n.name); return out.join('/'); }
  label(id) { return this.path(id).split('/').join(' > '); }
  child(pid, name) { for (const id of this.kids.get(pid || '') || []) if (this.byId.get(id).name === name) return this.byId.get(id); return null; }
  children(pid) { return (this.kids.get(pid || '') || []).map(id => this.byId.get(id)); }
  subtree(id) { const out = [id]; for (let i = 0; i < out.length; i++) out.push(...(this.kids.get(out[i]) || [])); return out; }
  height(id) { let h = 1; for (const c of this.kids.get(id) || []) h = Math.max(h, 1 + this.height(c)); return h; }
  // Depth-first, children in the order they were added: the order the UI and settings.categories use.
  ordered() { const out = [], walk = pid => { for (const n of this.children(pid)) { out.push(n); walk(n.id); } }; walk(''); return out; }
  paths() { return this.ordered().map(n => this.path(n.id)); }
  clone() { return new Tree(this.nodes.map(n => ({ ...n }))); }
  ensure(parts, newId) {
    let pid = '', created = 0;
    for (const raw of parts) {
      const name = cleanName(raw);
      let n = this.child(pid, name);
      if (!n) {
        if (this.nodes.length >= MAX_NODES) throw new TreeError('商品分类最多 1000 个（含父级）');
        n = this._add({ id: newId(), name, parentId: pid }); created++;
      }
      pid = n.id;
    }
    return { id: pid, created };
  }
  // The node a stored category value means. A valid slash path is found or created. A single name that
  // is not a top-level category and matches exactly one existing node, written with another separator
  // (／ \ > ＞ or spaces) or as the last level alone, links to that node: the same rule the screen
  // already used to show it. Anything else becomes a top-level category with that name.
  // Returns '' for no category, null for a value that cannot be a category (left as it is).
  resolve(value, newId) {
    if (value == null || String(value).trim() === '') return { id: '', created: 0 };
    const parts = splitPath(String(value));
    if (!parts) return null;
    if (parts.length > 1 || this.child('', parts[0])) return this.ensure(parts, newId);
    const s = parts[0], hits = new Set();
    for (const sep of [LEGACY_SEP, /\s+/]) {
      const p = s.split(sep).map(x => x.trim());
      if (p.length >= 2 && p.length <= MAX_DEPTH && p.every(Boolean)) { const id = this.byPath.get(p.join('/')); if (id) hits.add(id); }
    }
    for (const id of this.byLeaf.get(s) || []) hits.add(id);
    if (hits.size === 1) return { id: [...hits][0], created: 0 };
    return this.ensure(parts, newId);
  }
}

// Changes made from the category manager. Each returns the ids whose products need their path rewritten
// and, for merges, where products of a removed node go.
function addNode(tree, { name, parentId = '' }, newId) {
  const pid = parentId || '';
  if (pid && !tree.has(pid)) throw new TreeError('上级分类不存在', 404);
  const nm = cleanName(name);
  if (tree.child(pid, nm)) throw new TreeError('同一层已有同名分类「' + nm + '」');
  if ((pid ? tree.depth(pid) : 0) >= MAX_DEPTH) throw new TreeError('商品分类最多三级');
  return tree.ensure([...(pid ? tree.path(pid).split('/') : []), nm], newId).id;
}
function updateNode(tree, id, { name, parentId, merge = false }) {
  const n = tree.byId.get(id);
  if (!n) throw new TreeError('商品分类不存在', 404);
  const pid = parentId === undefined || parentId === null ? n.parentId : String(parentId);
  const nm = name === undefined || name === null ? n.name : cleanName(name);
  if (pid && !tree.has(pid)) throw new TreeError('上级分类不存在', 404);
  if (pid && tree.subtree(id).includes(pid)) throw new TreeError('不能把分类移动到自身或自己的子分类下面');
  if ((pid ? tree.depth(pid) : 0) + tree.height(id) > MAX_DEPTH) throw new TreeError('商品分类最多三级');
  const touched = tree.subtree(id), moved = {};
  const same = tree.child(pid, nm);
  if (same && same.id !== id) {
    if (!merge) throw Object.assign(new TreeError('同一层已有同名分类「' + nm + '」', 409), { extra: { conflict: same.id } });
    // Merge: children with the same name merge too, the rest move under the kept category.
    const into = (from, to) => {
      for (const c of tree.children(from.id)) {
        const twin = tree.child(to.id, c.name);
        if (twin) into(c, twin); else c.parentId = to.id;
      }
      moved[from.id] = to.id; from.parentId = '\u0000gone';
    };
    into(n, same);
    const kept = tree.nodes.filter(x => x.parentId !== '\u0000gone');
    return { tree: new Tree(kept), touched: [...new Set([...touched.map(x => moved[x] || x), ...new Tree(kept).subtree(same.id)])], moved };
  }
  n.name = nm; n.parentId = pid;
  return { tree: new Tree(tree.nodes), touched, moved };
}
function removeNode(tree, id) {
  if (!tree.has(id)) throw new TreeError('商品分类不存在', 404);
  if (tree.children(id).length) throw new TreeError('请先删除或改名商品分类下的子分类');
  return new Tree(tree.nodes.filter(n => n.id !== id));
}

function create(deps) {
  const { db, getMeta, setMeta, list, put, uid, log, restoring } = deps;
  const rawGet = db.prepare('SELECT value FROM meta WHERE key = ?');
  let cache = { raw: undefined, tree: null }, lastCats = null;
  const newId = () => 'cat' + uid();
  const read = () => {
    const r = rawGet.get(KEY), raw = r ? r.value : null;
    if (raw !== cache.raw) { let nodes = null; try { const v = raw && JSON.parse(raw); nodes = v && Array.isArray(v.nodes) ? v.nodes : null; } catch {} cache = { raw, tree: nodes ? new Tree(nodes) : null }; }
    return cache.tree;
  };
  const write = tree => setMeta(KEY, { v: 1, nodes: tree.nodes.map(({ id, name, parentId }) => ({ id, name, parentId })) });
  const isPath = v => !!splitPath(v);

  // put('products') hook. A writer either sets categoryId (the category manager, new screens) or the path
  // (everything else). The one it changed wins; the other is filled in.
  function onProduct(obj, old) {
    if (restoring() || !obj || typeof obj !== 'object') return;
    const base = read(); if (!base) return;
    const id = typeof obj.categoryId === 'string' ? obj.categoryId : '', oldId = old && typeof old.categoryId === 'string' ? old.categoryId : '';
    const cat = obj.category == null ? '' : String(obj.category), oldCat = old && old.category != null ? String(old.category) : '';
    const idIntent = base.has(id) && (!old || id !== oldId), catIntent = old ? cat !== oldCat : cat.trim() !== '';
    if (idIntent) { obj.category = base.path(id); return; }
    if (!catIntent && base.has(id)) return;
    const parts = splitPath(cat), hit = parts && base.byPath.get(parts.join('/'));
    if (hit) { obj.categoryId = hit; return; }  // the usual case: no copy of the tree needed
    const t = base.clone(); let r;
    try { r = t.resolve(cat, newId); } catch { r = null; }
    if (!r || !r.id) { delete obj.categoryId; return; }
    obj.categoryId = r.id;
    if (r.created) write(t);
  }
  // setMeta('settings') hook: paths added to settings.categories by other code become nodes; nodes whose
  // path was taken out and that no product uses go away.
  function onSettings(s) {
    if (restoring() || !s || !Array.isArray(s.categories)) return;
    const base = read(); if (!base) return;
    const sig = JSON.stringify(s.categories); if (sig === lastCats) return; lastCats = sig;
    const t = base.clone(); let changed = 0;
    const want = new Set();
    for (const v of s.categories) {
      const parts = splitPath(v); if (!parts) continue;
      for (let i = 1; i <= parts.length; i++) want.add(parts.slice(0, i).join('/'));
      try { changed += t.ensure(parts, newId).created; } catch {}
    }
    let gone = t.ordered().filter(n => !want.has(t.path(n.id)));
    if (gone.length) {
      const used = new Set(list('products').map(p => p.categoryId).filter(Boolean));
      const drop = new Set();
      for (const n of gone.reverse()) if (!used.has(n.id) && t.children(n.id).every(c => drop.has(c.id))) drop.add(n.id);
      if (drop.size) { write(new Tree(t.nodes.filter(n => !drop.has(n.id)))); return; }
    }
    if (changed) write(t);
  }
  // Builds the tree where it is missing and links every product to its node. Used once on upgrade, after a
  // restore and after demo data. Product paths are not rewritten here; ids are only added.
  function plan(startNodes) {
    const t = new Tree(startNodes || []), s = getMeta('settings', {}) || {}, products = list('products');
    for (const v of Array.isArray(s.categories) ? s.categories : []) { const parts = splitPath(v); if (parts) try { t.ensure(parts, newId); } catch {} }
    const rows = [], unlinked = [];
    // Full paths first, so a bare last-level name can still find the path it belongs to.
    const order = [...products].sort((a, b) => (String(a.category || '').includes('/') ? 0 : 1) - (String(b.category || '').includes('/') ? 0 : 1));
    for (const p of order) {
      if (typeof p.categoryId === 'string' && t.has(p.categoryId)) continue;
      let r; try { r = t.resolve(p.category, newId); } catch { r = null; }
      if (r === null) { unlinked.push(p.category); if (p.categoryId) rows.push([p, '']); continue; }
      if ((r.id || '') !== (p.categoryId || '')) rows.push([p, r.id]);
    }
    return { tree: t, rows, unlinked };
  }
  function apply({ tree, rows }) {
    const upd = db.prepare("UPDATE docs SET data = ? WHERE col = 'products' AND id = ?");
    for (const [p, id] of rows) { const o = { ...p }; if (id) o.categoryId = id; else delete o.categoryId; upd.run(JSON.stringify(o), String(p.id)); }
    write(tree); lastCats = null;
  }
  // Startup: first run makes a backup when there are products to link.
  function startup({ backup, tx }) {
    const cur = read(), p = plan(cur ? cur.nodes : []);
    if (cur && !p.rows.length && p.tree.nodes.length === cur.nodes.length) return;
    let file = '';
    if (!cur && p.rows.length && backup) file = backup();
    tx(() => apply(p));
    log(`商品分类改为上下层记录：${p.tree.nodes.length} 个分类，${p.rows.length} 个商品关联到分类${p.unlinked.length ? `，${p.unlinked.length} 个商品分类格式无效未关联` : ''}${file ? '；改前备份 ' + file : ''}`);
  }
  // After writeAll (restore, demo data): use the tree from the backup when it has one.
  function afterRestore(nodes) { apply(plan(Array.isArray(nodes) ? nodes : (nodes && Array.isArray(nodes.nodes) ? nodes.nodes : []))); }

  // Category manager: change the tree, write the path copy everywhere, return the new tree.
  function commit(t, touchedIds, moved) {
    const s = getMeta('settings', {}) || {};
    const legacy = (Array.isArray(s.categories) ? s.categories : []).filter(v => !isPath(v));
    write(t);
    s.categories = [...t.paths(), ...legacy];
    setMeta('settings', s); lastCats = JSON.stringify(s.categories);
    let changed = 0;
    if (touchedIds.length || Object.keys(moved).length) {
      const ids = new Set(touchedIds);
      for (const p of list('products')) {
        const cid = p.categoryId || '';
        if (!cid || !(ids.has(cid) || cid in moved)) continue;
        const to = cid in moved ? moved[cid] : cid;
        const path = t.has(to) ? t.path(to) : '';
        if (to === cid && path === p.category) continue;
        const next = { ...p, category: path }; if (path) next.categoryId = to; else delete next.categoryId;
        put('products', next); changed++;
      }
    }
    return changed;
  }
  const view = () => { const t = read() || new Tree(); return t.ordered().map(n => ({ id: n.id, name: n.name, parentId: n.parentId })); };
  return {
    read, view, onProduct, onSettings, startup, afterRestore,
    add(body) { const t = (read() || new Tree()).clone(); const id = addNode(t, body || {}, newId); commit(t, [], {}); return { id, path: t.path(id), tree: view() }; },
    update(id, body) {
      const t = (read() || new Tree()).clone(), before = t.path(id);
      const r = updateNode(t, id, body || {}); const changed = commit(r.tree, r.touched, r.moved);
      const to = r.moved[id] || id;
      return { id: to, from: before, path: r.tree.path(to), merged: !!r.moved[id], changed, tree: view() };
    },
    remove(id) {
      const t = (read() || new Tree()).clone(), path = t.path(id), next = removeNode(t, id);
      const changed = commit(next, [id], { [id]: '' });
      return { path, changed, tree: view() };
    },
    pathOf(id) { const t = read(); return t && t.has(id) ? t.path(id) : ''; }
  };
}

module.exports = { create, Tree, cleanName, splitPath, addNode, updateNode, removeNode, TreeError, MAX_DEPTH, MAX_NODES, KEY };

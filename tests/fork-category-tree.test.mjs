// Fork: product categories are records { id, name, parentId }; products point at one with categoryId.
// The slash path stays as a generated copy for reports, exports and the scanner app.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {start} from './helpers/open-api.mjs';
const require=createRequire(import.meta.url);
const T=require('../src/category-tree.js');
const setup=async t=>{const h=await start();t.after(()=>h.close());await h.ok('PUT','/api/settings',{modules:['inventory','products','sales','purchase','parties','finance']});return h;};
const data=async h=>(await h.ok('GET','/api/data')).data;
const settings=async h=>(await h.ok('GET','/api/data')).settings;
const tree=async h=>(await settings(h)).categoryTree;
const product=(h,name,body)=>h.ok('POST','/api/products',{name,unit:'個',stock:5,cost:2,price:4,...body});

test('names hold no slash and the hierarchy is the parent link',()=>{
  let n=0;const id=()=>'c'+(++n),t=new T.Tree();
  const drink=T.addNode(t,{name:'飲料'},id),tea=T.addNode(t,{name:'茶類',parentId:drink},id);
  assert.equal(t.path(tea),'飲料/茶類');assert.equal(t.label(tea),'飲料 > 茶類');
  assert.throws(()=>T.addNode(t,{name:'茶類/綠茶',parentId:drink},id),/不能含有/);
  assert.throws(()=>T.addNode(t,{name:'茶類',parentId:drink},id),/同名/);
  const green=T.addNode(t,{name:'綠茶',parentId:tea},id);
  assert.throws(()=>T.addNode(t,{name:'四級',parentId:green},id),/三级/);
  assert.throws(()=>T.updateNode(t,drink,{parentId:tea}),/自身/);
  assert.equal(t.resolve('飲料 茶類',id).id,tea,'a space-joined old value links to the existing node');
  assert.equal(t.resolve('飲料／茶類',id).id,tea,'a full-width slash links too');
  assert.equal(t.resolve('綠茶',id).id,green,'a unique last level links to its path');
  assert.equal(t.resolve('a/b/c/d',id),null,'an invalid old value is left alone');
});

test('category manager: add a child under a parent, rename and move by id, products follow',async t=>{
  const h=await setup(t);
  const drink=(await h.ok('POST','/api/category-tree',{name:'飲料'})).id;
  const tea=(await h.ok('POST','/api/category-tree',{name:'茶類',parentId:drink})).id;
  assert.equal((await h.admin('POST','/api/category-tree',{name:'茶類/綠茶',parentId:drink})).status,400);
  const p=await product(h,'烏龍茶',{categoryId:tea});
  assert.equal(p.categoryId,tea);assert.equal(p.category,'飲料/茶類');
  let d=await data(h);assert.deepEqual((await settings(h)).categories,['飲料','飲料/茶類']);
  // Rename the parent: the child keeps its id, the product keeps its categoryId, the path copy follows.
  let r=await h.ok('PUT','/api/category-tree/'+drink,{name:'飲品'});assert.equal(r.changed,1);
  d=await data(h);const q=d.products.find(x=>x.id===p.id);assert.equal(q.categoryId,tea);assert.equal(q.category,'飲品/茶類');
  // Move the child to the top level.
  r=await h.ok('PUT','/api/category-tree/'+tea,{parentId:''});
  d=await data(h);assert.equal(d.products.find(x=>x.id===p.id).category,'茶類');
  assert.deepEqual((await tree(h)).map(n=>[n.name,n.parentId]),[['飲品',''],['茶類','']]);
  // Delete: products become uncategorized.
  assert.equal((await h.admin('DELETE','/api/category-tree/'+drink)).status,200);
  assert.equal((await h.ok('DELETE','/api/category-tree/'+tea)).changed,1);
  d=await data(h);const z=d.products.find(x=>x.id===p.id);assert.equal(z.category,'');assert.equal(z.categoryId,undefined);
});

test('rename onto a sibling asks first, then merges children and products',async t=>{
  const h=await setup(t);
  const a=(await h.ok('POST','/api/category-tree',{name:'電子產品'})).id,b=(await h.ok('POST','/api/category-tree',{name:'3C'})).id;
  const a1=(await h.ok('POST','/api/category-tree',{name:'手機',parentId:a})).id,b1=(await h.ok('POST','/api/category-tree',{name:'手機',parentId:b})).id;
  const p1=await product(h,'甲',{categoryId:a1}),p2=await product(h,'乙',{categoryId:b1});
  const c=await h.admin('PUT','/api/category-tree/'+b,{name:'電子產品'});assert.equal(c.status,409);
  const r=await h.ok('PUT','/api/category-tree/'+b,{name:'電子產品',merge:true});assert.equal(r.id,a);assert.equal(r.merged,true);
  const d=await data(h);
  assert.deepEqual([d.products.find(x=>x.id===p1.id),d.products.find(x=>x.id===p2.id)].map(x=>[x.category,x.categoryId]),[['電子產品/手機',a1],['電子產品/手機',a1]]);
  assert.deepEqual((await tree(h)).map(n=>n.name),['電子產品','手機']);
});

test('older screens and imports that write slash paths still land in the tree',async t=>{
  const h=await setup(t);
  await h.ok('PUT','/api/categories',{list:['食品','食品/零食']});
  const ids=Object.fromEntries((await tree(h)).map(n=>[n.name,n.id]));
  assert.equal((await tree(h)).find(n=>n.name==='零食').parentId,ids['食品']);
  const p=await product(h,'洋芋片',{category:'食品/零食/洋芋片'});
  assert.ok(p.categoryId);const t3=await tree(h);assert.equal(t3.find(n=>n.id===p.categoryId).name,'洋芋片');
  // Upstream rename by path: the product follows, nothing is left dangling.
  await h.ok('PUT','/api/categories',{rename:{from:'食品',to:'食品飲料'}});
  const d=await data(h),q=d.products.find(x=>x.id===p.id),t4=await tree(h);
  assert.equal(q.category,'食品飲料/零食/洋芋片');assert.ok(t4.some(n=>n.id===q.categoryId));
  assert.ok(!t4.some(n=>n.name==='食品'),'the old name is gone from the tree');
  // Upstream delete by path.
  await h.ok('PUT','/api/categories',{remove:'食品飲料/零食/洋芋片'});
  assert.ok(!(await tree(h)).some(n=>n.name==='洋芋片'));
});

test('upgrade: existing slash and space values become records with parents, after a backup, without changing products',async t=>{
  let h=await setup(t);
  await h.ok('PUT','/api/categories',{list:['飲料/茶類','飲料/果汁']});
  const a=await product(h,'綠茶',{category:'飲料/茶類'}),b=await product(h,'柳橙汁',{category:'飲料/果汁'});
  const dir=h.dir;await h.close(false);
  // Simulate a database from before this change: no tree, no categoryId, a space-joined and a malformed value.
  const db=new DatabaseSync(path.join(dir,'erp.db'));
  db.prepare("DELETE FROM meta WHERE key='categoryTree'").run();
  for(const r of db.prepare("SELECT id,data FROM docs WHERE col='products'").all()){const o=JSON.parse(r.data);delete o.categoryId;if(o.id===b.id)o.category='飲料 果汁';db.prepare("UPDATE docs SET data=? WHERE col='products' AND id=?").run(JSON.stringify(o),r.id);}
  db.prepare("INSERT INTO docs (col,id,data,updated_at) VALUES ('products','bad',?,?)").run(JSON.stringify({id:'bad',name:'壞資料',category:'a/b/c/d',unit:'個',stock:0}),new Date().toISOString());
  db.close();
  h=await start('server',{dir});t.after(()=>h.close());
  assert.ok(fs.readdirSync(path.join(dir,'backups')).some(f=>/^pre-category-tree-\d+\.db$/.test(f)),'backup written before the upgrade');
  const d=await data(h),nodes=await tree(h),by=Object.fromEntries(nodes.map(n=>[n.id,n]));
  const pa=d.products.find(x=>x.id===a.id),pb=d.products.find(x=>x.id===b.id),bad=d.products.find(x=>x.id==='bad');
  assert.equal(by[pa.categoryId].name,'茶類');assert.equal(by[by[pa.categoryId].parentId].name,'飲料');
  assert.equal(by[pb.categoryId].name,'果汁','the space-joined value links to 飲料 > 果汁');
  assert.equal(pb.category,'飲料 果汁','stored text is not rewritten by the upgrade');
  assert.equal(bad.categoryId,undefined);assert.equal(bad.category,'a/b/c/d');
  // Running again changes nothing and writes no second backup.
  const n=fs.readdirSync(path.join(dir,'backups')).length;const dir2=h.dir;await h.close(false);
  h=await start('server',{dir:dir2});t.after(()=>h.close());
  assert.equal(fs.readdirSync(path.join(dir2,'backups')).length,n);
  assert.deepEqual(await tree(h),nodes);
});

test('backup and restore keep the tree and every product link',async t=>{
  const h=await setup(t);
  const top=(await h.ok('POST','/api/category-tree',{name:'五金'})).id,sub=(await h.ok('POST','/api/category-tree',{name:'螺絲',parentId:top})).id;
  const p=await product(h,'M3 螺絲',{categoryId:sub});
  const bk=await h.ok('GET','/api/backup');assert.ok(bk.data.categoryTree.nodes.some(n=>n.id===sub));
  await h.ok('PUT','/api/category-tree/'+sub,{name:'螺絲螺帽'});
  await h.ok('POST','/api/restore',bk);
  const d=await data(h),q=d.products.find(x=>x.id===p.id);
  assert.equal(q.categoryId,sub);assert.equal(q.category,'五金/螺絲');
  assert.equal((await tree(h)).find(n=>n.id===sub).name,'螺絲');
});

test('screen helpers read the tree and show paths as A > B',()=>{
  const html=fs.readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
  const vm=require('node:vm');
  const nodes=[{id:'a',name:'飲料',parentId:''},{id:'b',name:'茶類',parentId:'a'},{id:'c',name:'綠茶',parentId:'b'},{id:'d',name:'五金',parentId:''}];
  const c=vm.createContext({db:{settings:{categoryTree:nodes},products:[]}});
  vm.runInContext(html.slice(html.indexOf('const catTreeNodes ='),html.indexOf('function openCategoryTreePicker(')),c);
  const run=s=>vm.runInContext(s,c);
  assert.equal(run("catText('飲料/茶類')"),'飲料 > 茶類');
  assert.equal(run("catShown({categoryId:'c',category:'舊文字'})"),'飲料 > 茶類 > 綠茶','the record wins over the stored text');
  assert.equal(run("catShown({category:'飲料/茶類'})"),'飲料 > 茶類');
  assert.deepEqual(Array.from(run('catTreeIndex().ordered.map(n=>n.id)')),['a','b','c','d']);
  assert.equal(run("catTreeIndex().idOf(' 飲料 / 茶類 ')"),'b');
  assert.equal(run("catTreeIndex().height('a')"),3);
  assert.ok(run("catNameBad('a/b')"));assert.equal(run("catNameBad('Apple 配件')"),'');
  assert.match(html,/data-act="nlAdd"/);assert.match(html,/nlTreeMove: v => nlTreeMove\(v\)/);
});

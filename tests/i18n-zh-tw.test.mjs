import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {start} from './helpers/open-api.mjs';
const require=createRequire(import.meta.url),create=require('../src/vendor/i18n.js');
const catalog=JSON.parse(fs.readFileSync(new URL('../src/vendor/i18n-zh-TW.json',import.meta.url),'utf8'));
const html=fs.readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
const storage=initial=>{const data=new Map(initial?Object.entries(initial):[]);return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),data};};
// Give the runtime a zh-TW-only registry so create({catalog}) activates Traditional Chinese.
const opts={catalog,languages:{'zh-TW':{join:'',punct:false}}};

for(const [cn,tw]of [['库存管理','庫存管理'],['采购管理','採購管理'],['客户管理','客戶管理'],['系统设置','系統設定'],['保存偏好','儲存偏好'],['打印模板','列印範本'],['默认','預設'],['数据备份','資料備份'],['用户名','使用者名稱'],['退出登录','登出'],['审核','審核'],['质量','品質'],['项目管理','專案管理'],['发货','出貨'],['二维码','QR Code']])test('reviewed Traditional Chinese UI vocabulary: '+cn,async()=>{
 const api=create(opts);assert.equal(api.text(cn),cn);await api.setLanguage('zh-TW');assert.equal(api.text(cn),tw);await api.setLanguage('zh-CN');assert.equal(api.text(cn),cn);
});

test('switching to Traditional Chinese persists the local preference and reload restores it',async()=>{
 const st=storage({erp_prefs:JSON.stringify({theme:'dark'})});let loads=0;const api=create({...opts,catalog:undefined,storage:st,loadCatalog:async lang=>{loads++;assert.equal(lang,'zh-TW');return catalog;}});
 await api.init();assert.equal(loads,0);assert.equal(api.getLanguage(),'zh-CN');
 await api.setLanguage('zh-TW');assert.equal(loads,1);assert.equal(JSON.parse(st.getItem('erp_prefs')).language,'zh-TW');
 await api.setLanguage('zh-TW');assert.equal(loads,1);
 const reloaded=create({...opts,storage:st});await reloaded.init();assert.equal(reloaded.getLanguage(),'zh-TW');assert.equal(reloaded.text('库存管理'),'庫存管理');
});

test('business names and remarks stay as entered; CJK punctuation is kept, not rewritten to ASCII',async()=>{
 const api=create(opts);api.setBusinessValues(['张三','客户自定义备注']);await api.setLanguage('zh-TW');
 assert.equal(api.text('客户自定义备注'),'客户自定义备注');          // protected business text untouched
 assert.match(api.text('客户：张三'),/客戶/);assert.match(api.text('客户：张三'),/张三/); // label converts, name preserved
 assert.match(api.text('客户：张三'),/：/);                         // Chinese colon kept
 assert.doesNotMatch(api.text('保存，取消。'),/[,.]/);              // no ASCII punctuation inserted
});

test('bundled Traditional Chinese catalog is script-correct: all-Traditional values, no Simplified leftovers',()=>{
 assert.ok(Object.keys(catalog).length>8000);
 const simplifiedOnly='们这来说过还开关门问题电话实现给写买卖东单红时会个为发'; // chars that must not survive conversion
 for(const [k,v]of Object.entries(catalog)){assert.equal(typeof v,'string',k);assert.ok(v.trim(),k);assert.doesNotMatch(v,/<script/i,k);for(const ch of simplifiedOnly)assert.ok(!v.includes(ch),`${k} -> ${v} keeps Simplified ${ch}`);}
});

test('zh-TW resource is on the server whitelist with JSON MIME and no-cache',async t=>{
 const h=await start();t.after(()=>h.close());
 const r=await fetch(h.base+'/vendor/i18n-zh-TW.json');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/application\/json/);assert.equal(r.headers.get('cache-control'),'no-cache');assert.ok((await r.text()).length>1000);
});

test('the Settings dropdown and runtime expose every registered language',()=>{
 assert.match(html,/id="sLanguage"/);
 const api=create({catalog});const langs=api.languages();for(const code of ['zh-CN','en','zh-TW'])assert.ok(Object.hasOwn(langs,code),code);
});

test('every Chinese source fragment has a bundled Traditional Chinese catalog entry',()=>{
 const src=new URL('../src/',import.meta.url);for(const file of ['index.html',...fs.readdirSync(src).filter(f=>f.endsWith('.js'))])for(const match of fs.readFileSync(new URL(file,src),'utf8').matchAll(/[一-鿿]+/g))assert.ok(Object.hasOwn(catalog,match[0]),file+': '+match[0]);
});

// Fork default: Traditional Chinese unless the user explicitly picked another language.
const tw={'zh-TW':{join:'',punct:false},'en':{join:' ',punct:true}};
const boot=async prefs=>{const st=storage(prefs===undefined?{}:{erp_prefs:JSON.stringify(prefs)});const api=create({catalog,languages:tw,defaultLanguage:'zh-TW',storage:st});await api.init();return {api,st};};
test('fresh install defaults to Traditional Chinese',async()=>{
 const {api}=await boot();assert.equal(api.getLanguage(),'zh-TW');assert.equal(api.text('库存管理'),'庫存管理');
});
test('a zh-CN saved only as the page default (no languageChosen) still opens in Traditional Chinese',async()=>{
 const {api}=await boot({theme:'dark',pageSize:20,language:'zh-CN'});assert.equal(api.getLanguage(),'zh-TW');
});
test('an explicit Simplified Chinese choice is respected',async()=>{
 const {api}=await boot({language:'zh-CN',languageChosen:true});assert.equal(api.getLanguage(),'zh-CN');assert.equal(api.text('库存管理'),'库存管理');
});
test('a non-default language saved before the marker existed is kept',async()=>{
 const {api}=await boot({language:'en'});assert.equal(api.getLanguage(),'en');
});
test('switching language records it as an explicit choice',async()=>{
 const {api,st}=await boot();await api.setLanguage('zh-CN');const p=JSON.parse(st.getItem('erp_prefs'));assert.equal(p.language,'zh-CN');assert.equal(p.languageChosen,true);
 const again=create({catalog,languages:tw,defaultLanguage:'zh-TW',storage:st});await again.init();assert.equal(again.getLanguage(),'zh-CN');
});
test('browser build defaults to zh-TW; Settings shows and records the active language',()=>{
 const src=fs.readFileSync(new URL('../src/vendor/i18n.js',import.meta.url),'utf8');
 assert.match(src,/languages:LANGUAGES,defaultLanguage:'zh-TW'/);
 assert.match(html,/\(globalThis\.XerpI18n\?\.getLanguage\?\.\(\)\|\|prefs\.language\)===code\?'selected':''/);
 assert.match(html,/prefs\.language=next;prefs\.languageChosen=true;LS\.set\('prefs',prefs\)/);
});

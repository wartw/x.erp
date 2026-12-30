/* x.erp local presentation translations. No business data or API values are translated. */
(function(root,factory){
  // Registry of translatable interface languages. zh-CN is the source language and
  // is never translated. Each entry: catalog file, how translated word pieces are
  // joined (space for alphabetic languages, nothing for CJK), and whether Chinese
  // punctuation is rewritten to ASCII. Add a language by shipping its i18n-<code>.json
  // and listing it here and in the Settings dropdown.
  const LANGUAGES={
    'en':{label:'English',file:'i18n-en.json',join:' ',punct:true,locale:'en-US'},
    'zh-TW':{label:'繁體中文',file:'i18n-zh-TW.json',join:'',punct:false,locale:'zh-TW'},
    'es':{label:'Español',file:'i18n-es.json',join:' ',punct:true,locale:'es-ES'}
  };
  if(typeof module==='object'&&module.exports){module.exports=factory;module.exports.LANGUAGES=LANGUAGES;}
  else {
    const script=root.document.currentScript,base=script?.src||root.location.href;
    // This fork is Traditional-Chinese first: zh-TW unless the user picked another language.
    root.XerpI18n=factory({document:root.document,storage:root.localStorage,languages:LANGUAGES,defaultLanguage:'zh-TW',
      loadCatalog:async(lang)=>{
        const cfg=LANGUAGES[lang];if(!cfg)throw Error('Unknown language: '+lang);
        const url=new URL(cfg.file,base).href,r=await root.fetch(url,{cache:'no-cache'});
        if(!r.ok)throw Error(cfg.label+' translations could not be loaded.');return r.json();
      }});
  }
})(typeof globalThis==='object'?globalThis:this,function createI18n(options={}){
  const doc=options.document,storage=options.storage,records=new WeakMap(),attributes=new WeakMap();
  const attrs=['title','placeholder','aria-label','data-label','alt'];
  const SOURCE='zh-CN';
  const LANGUAGES=options.languages||{'en':{join:' ',punct:true},'zh-TW':{join:'',punct:false}};
  const catalogs={},pendingLoad={};
  let dictionary=null,trie,observer,scheduled=false,business=new Set(),businessList=[];
  const valid=next=>next===SOURCE||Object.hasOwn(LANGUAGES,next);
  let language=valid(options.defaultLanguage)?options.defaultLanguage:SOURCE,active=null;
  // A stored zh-CN without languageChosen is the page's own default saved along with other
  // preferences, not a user choice, so it falls back to defaultLanguage.
  try{const p=JSON.parse(storage?.getItem('erp_prefs')||'{}');if(valid(p.language)&&(p.languageChosen||p.language!==SOURCE))language=p.language;}catch{}
  // A catalog passed directly (tests, or an inlined bundle) serves whichever language is activated.
  if(options.catalog)for(const code of Object.keys(LANGUAGES))catalogs[code]=options.catalog;
  function setDictionary(cat){dictionary=cat||null;trie=null;}
  const hasHan=s=>/[一-鿿]/.test(s);
  const joinWith=()=>active?.join??' ';
  function wordText(word){
    if(Object.hasOwn(dictionary,word))return dictionary[word];
    // Some UI labels are assembled from two Chinese constants. Match those pieces
    // without changing the underlying enum values or requiring a duplicate key.
    if(!trie){trie={};for(const [key,value]of Object.entries(dictionary)){let branch=trie;for(const c of key)branch=branch[c]||(branch[c]={});branch.value=value;}}
    const result=[];let unmatched='';
    for(let i=0;i<word.length;){let branch=trie,best,end=i;for(let j=i;j<word.length&&branch[word[j]];j++){branch=branch[word[j]];if(branch.value){best=branch.value;end=j+1;}}
      if(best){if(unmatched){result.push(unmatched);unmatched='';}result.push(best);i=end;}else unmatched+=word[i++];
    }
    if(unmatched)result.push(unmatched);return result.join(joinWith());
  }
  function setBusinessValues(values){business=new Set((values||[]).filter(v=>typeof v==='string'&&v.length>1&&v.length<=20000));businessList=[...business].filter(v=>hasHan(v)).sort((a,b)=>b.length-a.length);}
  function text(value,{protect=true}={}){
    const s=String(value??'');if(language===SOURCE||!dictionary||!hasHan(s))return s;
    const trim=s.trim();if(protect&&business.has(trim))return s;
    if(Object.hasOwn(dictionary,trim))return s.replace(trim,dictionary[trim]);
    // Placeholders keep names/remarks intact even when surrounded by translated labels.
    const kept=[];let input=s;
    if(protect)for(const value of businessList){if(input.includes(value)){
      input=input.replace(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'g'),(matched,index)=>{
        const before=input.slice(0,index).match(/[一-鿿]+$/)?.[0]||'',after=input.slice(index+matched.length).match(/^[一-鿿]+/)?.[0]||'';
        if((before||after)&&Object.hasOwn(dictionary,before+matched+after))return matched;
        const key=''+kept.length+'';kept.push(matched);return key;
      });
    }}
    if(active?.punct){
      const j=joinWith();
      input=input.replace(/[一-鿿]+/g,word=>j+wordText(word)+j)
        .replace(/[ \t]{2,}/g,' ').replace(/ +([，。；：？！、])/g,'$1')
        .replace(/，/g,', ').replace(/。/g,'. ').replace(/；/g,'; ').replace(/：/g,': ').replace(/？/g,'?').replace(/！/g,'!').replace(/、/g,', ');
    }else{
      // CJK targets (e.g. Traditional Chinese): convert in place, keep original punctuation.
      input=input.replace(/[一-鿿]+/g,word=>wordText(word));
    }
    return input.replace(/(\d+)/g,(_,i)=>kept[+i]).trim();
  }
  // Fork: the reverse of text() for spreadsheet headers — translated wording back to the source wording.
  let reverse=null,reverseOf=null;
  function source(value){
    const s=String(value??''),trim=s.trim();if(language===SOURCE||!dictionary||!trim)return s;
    if(Object.hasOwn(dictionary,trim))return s;
    if(reverseOf!==dictionary){reverse=new Map();reverseOf=dictionary;for(const [k,v]of Object.entries(dictionary)){const t=String(v).toLowerCase();if(!Object.hasOwn(dictionary,v)&&!reverse.has(t))reverse.set(t,k);}}
    const whole=reverse.get(trim.toLowerCase());if(whole!=null)return s.replace(trim,()=>whole);
    if(active?.punct)return s;
    return s.replace(/[\u4e00-\u9fff]+/g,word=>{
      if(Object.hasOwn(dictionary,word))return word;
      let out='';
      for(let i=0;i<word.length;){let end=word.length;for(;end>i;end--){const part=word.slice(i,end);if(Object.hasOwn(dictionary,part)||reverse.has(part))break;}
        if(end>i){const part=word.slice(i,end);out+=Object.hasOwn(dictionary,part)?part:reverse.get(part);i=end;}else out+=word[i++];}
      return out;
    });
  }
  const known=value=>{const t=String(value??'').trim(),runs=t.match(/[\u4e00-\u9fff]+/g);return !!t&&!!dictionary&&(Object.hasOwn(dictionary,t)||source(t)!==t||!!runs&&runs.every(w=>Object.hasOwn(dictionary,w)));};
  function ignore(el,attr=false){return !!el?.closest?.((attr?'script,style,code,pre,[data-i18n-user],[translate="no"]':'script,style,textarea,input,code,pre,#avatar,.avatar,[data-i18n-user],[translate="no"],[contenteditable="true"]'));}
  function translateNode(node){
    if(ignore(node.parentElement))return;
    let now=node.nodeValue||'';const old=records.get(node);
    if(language===SOURCE){
      if(old&&now===old.translated)node.nodeValue=old.original;
      records.delete(node);return;
    }
    if(old){
      if(old.lang===language&&now===old.translated)return;      // already shown in this language
      if(now===old.translated)node.nodeValue=now=old.original;   // shown in another language: start from the source text
      records.delete(node);
    }
    const uiOnly=node.parentElement?.closest?.('button,th,.nav-label,.nav-group,.field>span,.page-head h1,.card-head h3,.dd-head');
    const translated=text(now,{protect:!uiOnly});if(now===translated)return;
    const parent=node.parentElement;
    // An option without value takes its value from its text: preserve its API code first.
    if(parent?.tagName==='OPTION'&&!parent.hasAttribute('value'))parent.setAttribute('value',parent.value??now);
    records.set(node,{original:now,translated,lang:language});node.nodeValue=translated;
  }
  function translateAttributes(el){
    if(ignore(el,true))return;
    let map=attributes.get(el);if(!map){map={};attributes.set(el,map);}
    for(const name of attrs){
      let current=el.getAttribute(name);const old=map[name];if(current==null)continue;
      if(language===SOURCE){if(old&&current===old.translated)el.setAttribute(name,old.original);delete map[name];continue;}
      if(old){
        if(old.lang===language&&current===old.translated)continue;
        if(current===old.translated){el.setAttribute(name,current=old.original);}
        delete map[name];
      }
      const translated=text(current);if(current!==translated){map[name]={original:current,translated,lang:language};el.setAttribute(name,translated);}
    }
  }
  function translateRoot(root=doc?.body){
    if(!root||!doc)return;
    if(root.nodeType===3){translateNode(root);return;}
    translateAttributes(root);
    for(const el of root.querySelectorAll?.('*')||[])translateAttributes(el);
    const walker=doc.createTreeWalker(root,4);for(let node=walker.nextNode();node;node=walker.nextNode())translateNode(node);
    if(doc.documentElement)doc.documentElement.lang=language;
  }
  const queued=new Set();
  function schedule(root){
    if(!root)return;queued.add(root.nodeType===3?root.parentElement:root);if(scheduled)return;scheduled=true;
    (options.queueMicrotask||globalThis.queueMicrotask)(()=>{scheduled=false;const roots=[...queued];queued.clear();for(const r of roots)if(r?.isConnected!==false)translateRoot(r);});
  }
  function observe(){
    const Observer=options.MutationObserver||globalThis.MutationObserver;
    if(observer||!doc?.body||!Observer)return;
    observer=new Observer(changes=>{
      if(language===SOURCE)return;
      for(const change of changes){
        if(change.type==='childList')for(const node of change.addedNodes)schedule(node);
        else schedule(change.target);
      }
    });
    observer.observe(doc.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attrs});
  }
  async function load(lang){
    if(catalogs[lang])return catalogs[lang];
    if(!pendingLoad[lang])pendingLoad[lang]=Promise.resolve().then(()=>options.loadCatalog(lang)).then(v=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid translation catalog.');catalogs[lang]=v;return v;}).catch(e=>{delete pendingLoad[lang];throw e;});
    return pendingLoad[lang];
  }
  async function setLanguage(next,{persist=true}={}){
    if(!valid(next))throw Error('Unsupported language');
    let cat=null;
    if(next!==SOURCE)cat=await load(next); // A failed load must not save an unusable preference.
    language=next;active=next===SOURCE?null:LANGUAGES[next];setDictionary(cat);
    if(persist)try{const prefs=JSON.parse(storage?.getItem('erp_prefs')||'{}');prefs.language=language;prefs.languageChosen=true;storage?.setItem('erp_prefs',JSON.stringify(prefs));}catch{}
    translateRoot();observe();return language;
  }
  function translateHTML(html){
    if(language===SOURCE||!dictionary)return html;
    const Parser=options.DOMParser||globalThis.DOMParser;if(!Parser)return html;
    const parsed=new Parser().parseFromString(html,'text/html');
    // Use a local tree walker for the detached print document; source data stays untouched.
    for(const el of parsed.querySelectorAll('*')){
      if(ignore(el,true))continue;for(const attr of attrs)if(el.hasAttribute(attr))el.setAttribute(attr,text(el.getAttribute(attr)));
    }
    const walker=parsed.createTreeWalker(parsed.documentElement,4);
    for(let node=walker.nextNode();node;node=walker.nextNode())if(!ignore(node.parentElement))node.nodeValue=text(node.nodeValue);
    parsed.documentElement.lang=language;return '<!doctype html>'+parsed.documentElement.outerHTML;
  }
  function translateChart(cfg){
    if(language===SOURCE)return cfg;
    for(const d of cfg.data?.datasets||[])if(d.label)d.label=text(d.label,{protect:false});
    if(cfg.data?.labels)cfg.data.labels=cfg.data.labels.map(v=>text(v));
    return cfg;
  }
  function amountWords(value){
    const small=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
    const tens=['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
    const words=n=>n<20?small[n]:n<100?tens[Math.floor(n/10)]+(n%10?'-'+small[n%10]:''):n<1000?small[Math.floor(n/100)]+' hundred'+(n%100?' '+words(n%100):''):(()=>{for(const [scale,name]of [[1e12,'trillion'],[1e9,'billion'],[1e6,'million'],[1e3,'thousand']])if(n>=scale)return words(Math.floor(n/scale))+' '+name+(n%scale?' '+words(n%scale):'');})();
    const n=Number(value)||0,cents=Math.round((Math.abs(n)+Number.EPSILON)*100);
    if(!Number.isSafeInteger(cents))throw Error('Amount exceeds the supported range');
    return (n<0?'minus ':'')+words(Math.floor(cents/100))+' yuan'+(cents%100?' and '+words(cents%100)+' cent(s)':' only');
  }
  return {text,source,known,translateRoot,translateHTML,translateChart,amountWords,setLanguage,setBusinessValues,getLanguage:()=>language,getLocale:()=>({en:'en-US',es:'es-ES','zh-TW':'zh-TW'})[language]||'zh-CN',
    languages:()=>({'zh-CN':{label:'简体中文'},...LANGUAGES}),
    async init(){await setLanguage(language,{persist:false});return language;},disconnect(){observer?.disconnect();observer=null;}};
});

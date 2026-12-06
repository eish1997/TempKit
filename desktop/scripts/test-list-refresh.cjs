// Delayed host responses exercise actual render functions, not native rendering.
const {test}=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function fixture(kind){
 const pending=[];
 const element=()=>({children:[],setAttribute(){},dataset:{},append(...children){this.children.push(...children)},prepend(child){this.children.unshift(child)},querySelectorAll(){return []},replaceChildren(...children){this.children=children}});
 const root=element();
 const context=vm.createContext({window:{__TAURI__:{event:{listen:async()=>()=>{}}}},cardCover:()=>'',paintPin(){},document:{createElement:element},$:()=>root,content:root,abilities:[],
  quickgenIcons:{check:"",plus:""},presets:[{id:'one',name:'One',prompt:'Prompt'}],save:async()=>{},fail(){},
  invoke:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))});
 const app=fs.readFileSync(path.join(__dirname,kind==='main'?'../ui/app.js':'../ui/manager.js'),'utf8');
 if(kind==='library'){
  const navigation=fs.readFileSync(path.join(__dirname,'../ui/manager-navigation.js'),'utf8');
  vm.runInContext(navigation,context);
  vm.runInContext(app.slice(app.indexOf('function libraryPage()'),app.indexOf('const mode=')),context);
  const nav=context.window.quickgenManagerNavigation.create({content:root,heading:{},back:{},message:{},
   invoke:(command,args)=>command==='manager_page_size'?Promise.resolve():context.invoke(command,args)});
  return {root,pending,refresh:()=>nav.start(vm.runInContext('libraryPage()',context))};
 }
 const start=app.indexOf('async function renderAbilities()');
 vm.runInContext('let abilityRenderSequence=0;'+app.slice(start,app.indexOf('(async()=>{try{const cfg=',start)),context);
 return {root,pending,refresh:()=>vm.runInContext('renderAbilities()',context)};
}
for(const kind of ['main','library'])test(`${kind}: older response cannot remove a newly added card`,async()=>{
 const f=fixture(kind),old=f.refresh();await new Promise(setImmediate);const latest=f.refresh();await new Promise(setImmediate);
 f.pending[1].resolve({abilities:[{id:'one',name:'One'}]});await latest;
 f.pending[0].resolve({abilities:[]});await old;
 if(kind==='main')assert.equal(f.root.children[0]?.dataset.ability,'one');
 else assert.equal(f.root.children[0].children[0].children[1].textContent,'One');
});
test('failed refresh leaves displayed cards intact and a subsequent refresh recovers',async()=>{
 const f=fixture('main');let work=f.refresh();f.pending[0].resolve({abilities:[{id:'one',name:'One'}]});await work;
 work=f.refresh();f.pending[1].reject(Error('read failed'));await assert.rejects(work,/read failed/);
 assert.equal(f.root.children[0].dataset.ability,'one');
 work=f.refresh();f.pending[2].resolve({abilities:[{id:'two',name:'Two'}]});await work;
 assert.equal(f.root.children[0].dataset.ability,'two');
});

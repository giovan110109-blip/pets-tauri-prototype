const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const {join}=require('node:path')
const window={}
vm.runInNewContext(fs.readFileSync(join(__dirname,'../ui/game-draw.js'),'utf8'),{window})
const {recordPromptBatch,repeatStats}=window.PetDrawGame

test('prompt repeats are measured separately per category and difficulty from a bounded sample',()=>{
  let rows=recordPromptBatch([],'动物/easy',['cat','cat','dog'])
  rows=recordPromptBatch(rows,'动物/hard',['whale','crab'])
  rows=recordPromptBatch(rows,'动物/easy',['cat','turtle'])
  let r=repeatStats(rows.find(v=>v.key==='动物/easy').sample)
  assert.equal(r.shown,4);assert.equal(r.repeated,1)
  assert.equal(repeatStats(rows.find(v=>v.key==='动物/hard').sample).repeated,0)
  for(let i=0;i<100;i++)rows=recordPromptBatch(rows,'动物/easy',['cat','dog'])
  assert.equal(rows.find(v=>v.key==='动物/easy').sample.length,120)
  for(let i=0;i<80;i++)rows=recordPromptBatch(rows,String(i),['cat'])
  assert.equal(rows.length,48)
})

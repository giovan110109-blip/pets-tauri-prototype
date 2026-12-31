const {test}=require('node:test')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const path=require('node:path')

test('经营配置可合入完整清单，拒绝未知资源、越界、非法名称和错误模式',()=>{
  const check=execFileSync('python3',['-B','-c',`
import json,copy
from tools.package import files,check_manifest
paths,m=files('examples/grow-together')
m.update(json.load(open('profiles/farm-example.json')))
check_manifest(m,paths)
for key,value in [('mode','turn-based'),('changes',{'missing':1}),('changes',{'grain':5}),('changes',{'grain':True}),('action','constructor')]:
    bad=copy.deepcopy(m)
    actions=bad['rules']['config']['actions']
    if key=='mode': bad['mode']=value
    elif key=='action': actions[value]=actions.pop('bake')
    else: actions['harvest'][key]=value
    try: check_manifest(bad,paths)
    except ValueError: continue
    raise AssertionError(key)
print('ok')
`],{cwd:path.join(__dirname,'..')})
  assert.equal(check.toString().trim(),'ok')
})

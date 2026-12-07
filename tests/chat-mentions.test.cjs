const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')

function fixture() {
  function element() {
    const listeners = new Map()
    return {
      value: '', children: [], setAttribute(){}, removeAttribute(){}, focus(){}, scrollIntoView(){},
      addEventListener(type, handler) { listeners.set(type,handler) },
      replaceChildren(...children) { this.children = children },
      append(...children) { this.children.push(...children) },
      dispatchEvent(event) { listeners.get(event.type)?.(event) },
      setSelectionRange(a,b) { this.selectionStart=a; this.selectionEnd=b },
    }
  }
  const field = element(), menu = element(), painted = []
  const doc = { ...element(), createElement: element, querySelector: key => key === '#draft' ? field : menu }
  const box = vm.createContext({document:doc, Event})
  vm.runInContext(fs.readFileSync(require.resolve('../ui/chat-mentions.js'),'utf8'),box)
  const mentions = box.petGroupMentions, self = 'a'.repeat(24), peer = 'b'.repeat(24)
  const set = (all) => mentions.set({conversationId:'pet-group:'+'c'.repeat(24),members:[
    {id:self,nickname:'我'}, {id:peer,nickname:'婧婧',avatar:'https://example.test/avatar.webp'},
  ]},self,true,all,(node,initial,url) => { painted.push([initial,url]); node.textContent=initial })
  const type = (value) => {
    field.value=value
    field.setSelectionRange(value.length,value.length)
    field.dispatchEvent(new Event('input'))
  }
  const choose = () => mentions.key({key:'Enter',preventDefault(){}})
  const targets = () => JSON.parse(JSON.stringify(mentions.payload()))
  return {field,menu,painted,set,type,choose,targets,peer}
}

test('member candidates use shared avatar painter; old server retains individual mentions', () => {
  const f=fixture()
  f.set(false)
  f.type('@')
  assert.equal(f.menu.children.length,1)
  assert.deepEqual(f.painted,[['婧','https://example.test/avatar.webp']])
  f.choose()
  assert.equal(f.field.value,'@婧婧 ')
  assert.deepEqual(f.targets(),{mentionIds:[f.peer]})
})

test('typing @all selects a real broadcast without mixing person IDs; removing it clears the broadcast', () => {
  const f=fixture()
  f.set(true)
  f.type('@all')
  assert.equal(f.menu.children.length,1)
  f.choose()
  assert.equal(f.field.value,'@全体成员 ')
  assert.deepEqual(f.targets(),{mentionAll:true})
  f.type('普通消息')
  assert.deepEqual(f.targets(),{})
  f.set(false)
  f.type('@all')
  assert.equal(f.menu.hidden,true)
})

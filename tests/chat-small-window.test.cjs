const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const read = file => fs.readFileSync(new URL('../ui/' + file, 'file://' + __filename), 'utf8')
const chat = read('chat.js'), social = read('pet-social.js')
const excerpt = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b))

test('interaction drawer attaches before the actual nested composer rather than the old root', () => {
  const html = read('chat.html')
  assert.match(html, /<div class="chat-content">[^]*?<footer class="composer"/)
  const drawer = { setAttribute() {} }, mounted = []
  const footer = { before: node => mounted.push(node) }
  const context = {
    document: { querySelector: sel => sel === '.chat-content > .composer' ? footer : null },
    el: () => drawer
  }
  vm.runInNewContext(excerpt(social, '  const drawerComposer', '  const drawerIcons'), context)
  assert.equal(mounted[0], drawer)
  assert.equal(drawer.id, 'chat-social-drawer')
  assert.equal(drawer.hidden, true)
})

test('friend and group open only their picker; invalid or incapable conversation explains why', async () => {
  const updates=[], opened=[]
  const env={
    selected:undefined, friends:{gamesVersion:1}, isGroup: x=>x.group, conversationName:x=>x.name,
    showStatus: msg=>updates.push(msg),
    window:{pet:{socialCapabilities:async()=>({ok:true,data:{version:1,photoVersion:1}})},
      petSocial:{toggleDrawer:x=>opened.push(x)}}
  }
  vm.createContext(env)
  vm.runInContext(excerpt(chat,'async function openSocialRecord','function isFootball'),env)
  await env.openSocialRecord()
  assert.match(updates.at(-1),/请选择/)
  env.selected={conversationId:'direct', name:'好友',canSend:true}
  await env.openSocialRecord()
  assert.equal(opened.at(-1).id,'direct')
  assert.equal(opened.at(-1).socialEnabled,true)
  env.selected={conversationId:'group',name:'一家人',group:true}
  await env.openSocialRecord()
  assert.equal(opened.at(-1).games.groupId,'group')
  env.friends={}
  await env.openSocialRecord()
  assert.match(updates.at(-1),/暂不支持/)
  assert.equal(opened.length,2)
})

test('the group dialog keeps the actions outside the scrolling content and lays out checkboxes inline', () => {
  assert.match(read('chat.html'), /class="group-dialog-content">[^]*?id="group-choices"[^]*?id="group-feedback"[^]*?<\/p>\s*<\/div>\s*<div class="group-actions">/)
  assert.match(read('chat.css'), /\.group-dialog-content\s*\{[^}]*overflow:auto/)
  assert.match(read('chat.css'), /\.group-choice\s*\{[^}]*display:flex[^}]*align-items:center/)
  assert.match(read('chat.css'), /#group-select\s*\{[^}]*border:0/)
})

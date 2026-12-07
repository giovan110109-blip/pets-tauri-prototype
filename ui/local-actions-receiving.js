'use strict'

function createReceivingActions({$, api, getRole, builtIns, getCached, isBlocked, message}) {
  const panel = $('receiving-actions'), open = $('open-receiving'), list = $('receiving-list')
  const note = $('receiving-note')
  const events = [['text','收到消息','lookAround','四处看看'], ['knock','收到敲敲','lookAround','四处看看'], ['heart','收到爱心','shy','害羞'], ['interaction','收到互动','wave','挥手']]
  let revision = 0, choices = {}, busy = false, loaded = false
  const isOpen = () => !panel.hidden
  const keyOf = choice => choice ? choice.source + ':' + choice.id : ''
  const split = value => {
    if (!value) return null
    const at = value.indexOf(':')
    return { source:value.slice(0,at), id:value.slice(at+1) }
  }

  function render() {
    if (!isOpen()) return
    const built = builtIns(), locals = getCached()
    const option = (value, name) => new Option(name,value)
    const group = (name, values, source) => {
      const node = document.createElement('optgroup')
      node.label = name
      for (const value of values) node.append(option(source+':'+value.id,value.name))
      return node
    }
    list.replaceChildren(...events.map(([event,label,fallbackId,fallbackName]) => {
      const row = document.createElement('section'), caption = document.createElement('label')
      const select = document.createElement('select')
      const controls = document.createElement('div')
      const preview = document.createElement('button'), restore = document.createElement('button')
      row.className = 'receiving-row'
      controls.className = 'receiving-controls'
      select.id = caption.htmlFor = 'receiving-' + event
      caption.textContent = label
      select.className = 'pet-select'
      const fallbackAvailable = built.some(action => action.id === fallbackId)
      select.append(option('', fallbackAvailable ? '默认 · '+fallbackName : '默认 · 提示反馈'))
      if (built.length) select.append(group('内置动作',built,'motion'))
      if (locals.length) select.append(group('已下载和本机动作',locals,'local'))
      const configured = keyOf(choices[event])
      const display = [...select.options].some(item => item.value === configured) ? configured : ''
      select.value = display
      select.disabled = !loaded || busy
      preview.type = restore.type = 'button'
      preview.id = 'receiving-preview-' + event
      restore.id = 'receiving-reset-' + event
      preview.textContent = '试播'
      restore.textContent = '恢复默认'
      preview.disabled = !loaded || busy || (!display && !fallbackAvailable)
      restore.disabled = !loaded || busy || !configured
      select.onchange = () => void save(event,split(select.value),select.id)
      restore.onclick = () => void save(event,null,select.id)
      preview.onclick = () => void previewAction(event,preview.id)
      controls.append(select,preview,restore)
      row.append(caption,controls)
      return row
    }))
  }

  async function load() {
    const role = getRole(), generation = ++revision
    busy = false
    choices = {}
    loaded = false
    if (!isOpen() || !role) return
    $('receiving-role').textContent = role.displayName
    note.textContent = ''
    render()
    try {
      const result = await api.incomingSettings(role.id)
      if (generation !== revision || role !== getRole()) return
      choices = result || {}
      loaded = true
      render()
    } catch (error) {
      if (generation === revision) note.textContent = message(error,'无法读取接收动作。')
    }
  }

  async function perform(work, focusId, fallback) {
    const role = getRole(), generation = revision
    if (!isOpen() || !loaded || busy || !role || isBlocked()) return
    busy = true
    note.textContent = ''
    render()
    try {
      const result = await work(role.id)
      if (generation !== revision || role !== getRole()) return
      if (result) choices = result
    } catch (error) {
      if (generation === revision) note.textContent = message(error,fallback)
    } finally {
      if (generation === revision && role === getRole()) {
        busy = false
        render()
        $(focusId)?.focus()
      }
    }
  }
  const save = (event,choice,focusId) => perform(id=>api.saveIncoming(id,event,choice),focusId,'未能保存接收动作。')
  const previewAction = (event,focusId) => perform(async id=>{ await api.previewIncoming(id,event) },focusId,'桌宠暂时无法试播。')

  function close() {
    if (!isOpen()) return
    revision++
    panel.hidden = true
    panel.parentElement.classList.remove('receiving-open')
    open.setAttribute('aria-expanded','false')
    open.focus()
  }
  open.hidden = typeof api?.incomingSettings !== 'function'
  open.addEventListener('click', () => {
    if (isOpen()) return close()
    if (!getRole() || isBlocked()) return
    panel.hidden = false
    panel.parentElement.classList.add('receiving-open')
    open.setAttribute('aria-expanded','true')
    $('receiving-back').focus()
    void load()
  })
  $('receiving-back').addEventListener('click',close)
  return {isOpen, close, render, load}
}

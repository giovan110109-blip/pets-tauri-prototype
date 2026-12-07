'use strict';

globalThis.petGroupMentions = ((field, menu) => {
  const drafts = new Map()
  const max = 5
  const everyone = { id: 'all', nickname: '全体成员' }
  let groupId, members = [], enabled = false, allowAll = false, paintAvatar, index = 0, query, before, composing = false
  const native = () => field.input ?? field
  const value = () => field.value ?? ''
  const draft = () => drafts.get(groupId)
  const name = (person) => person.nickname?.trim() || '群成员'
  const validId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)
  function close() {
    query = undefined
    menu.hidden = true
    menu.replaceChildren()
    field.setAttribute('aria-expanded', 'false')
    field.removeAttribute('aria-activedescendant')
  }
  function edit(next, start, end, newEnd) {
    const old = draft()
    if (!groupId || !old) return
    const verified = old.text.slice(0, start) === next.slice(0, start) &&
      old.text.slice(end) === next.slice(newEnd)
    const delta = newEnd - end
    const ranges = verified ? old.ranges.flatMap((r) => r.end <= start ? [r] : r.start >= end
      ? [{ ...r, start: r.start + delta, end: r.end + delta }] : []) : []
    drafts.set(groupId, { text: next, ranges })
  }
  function selectedMentions() {
    const data = draft()
    if (!enabled || !data || data.text !== value()) return []
    const allowed = new Set(members.map((person) => person.id))
    if (allowAll) allowed.add(everyone.id)
    return [...new Set(data.ranges.filter((r) => allowed.has(r.id) &&
      data.text.slice(r.start, r.end) === r.token &&
      (r.start === 0 || /[\s([{，。！？：；、]/u.test(data.text[r.start - 1])) &&
      (r.end === data.text.length || /[\s)\]}，。！？：；、,.!?;:]/u.test(data.text[r.end]))).map((r) => r.id))]
      .sort()
  }
  function select(choice) {
    const current = query
    if (!current || !choice || current.text !== value() || current.groupId !== groupId) return
    const ids = selectedMentions().filter(id => id !== everyone.id)
    if (choice.id !== everyone.id && ids.length >= max && !ids.includes(choice.id)) return
    const token = '@' + name(choice)
    const next = current.text.slice(0, current.start) + token + ' ' + current.text.slice(current.end)
    if (next.length > 500) return
    if (!draft()) drafts.set(groupId, { text: current.text, ranges: [] })
    const end = current.start + token.length
    edit(next, current.start, current.end, end + 1)
    draft().ranges.push({ id: choice.id, start: current.start, end, token })
    field.value = next
    close()
    field.focus()
    const caret = () => {
      if (field.value === next && groupId === current.groupId) native().setSelectionRange?.(end + 1, end + 1)
    }
    caret()
    if (field.updateComplete) void field.updateComplete.then(caret)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  function highlight(scroll = false) {
    [...menu.children].forEach((option, i) => option.setAttribute('aria-selected', String(i === index)))
    const active = menu.children[index]
    if (active?.id) field.setAttribute('aria-activedescendant', active.id)
    if (scroll) active?.scrollIntoView({ block: 'nearest' })
  }
  function refresh() {
    if (!enabled || composing) return close()
    const text = value()
    const input = native()
    const end = input.selectionStart
    if (typeof end !== 'number' || input.selectionEnd !== end) return close()
    const left = text.slice(0, end)
    const match = /(?:^|[\s([{，。！？：；、])[@＠]([^@＠\n]{0,36})$/u.exec(left)
    if (!match) return close()
    const start = end - match[1].length - 1
    if (draft()?.ranges.some((r) => r.start === start && end <= r.end + 1)) return close()
    const needle = match[1].trim().toLocaleLowerCase()
    const ids = selectedMentions().filter(id => id !== everyone.id)
    const choices = members.filter((person) => name(person).toLocaleLowerCase().includes(needle) &&
      (ids.length < max || ids.includes(person.id)))
    if (allowAll && ['all', '全体成员', '所有人'].some(term => term.startsWith(needle))) choices.unshift(everyone)
    if (!choices.length) return close()
    const same = query?.start === start && query?.end === end && query.text === text && query.choices.length === choices.length && query.choices.every((p,i) => p.id === choices[i].id && p.avatar === choices[i].avatar && name(p) === name(choices[i]))
    if (same) return
    index = 0
    query = { choices, text, start, end, groupId }
    const duplicates = new Map()
    for (const person of choices) duplicates.set(name(person), (duplicates.get(name(person)) ?? 0) + 1)
    const seen = new Map()
    const options = choices.map((person, i) => {
      const option = document.createElement('button')
      option.type = 'button'
      option.tabIndex = -1
      option.id = 'mention-option-' + i
      option.setAttribute('role', 'option')
      const nickname = name(person)
      const fallback = document.createElement('span')
      fallback.className = 'mention-avatar'
      fallback.setAttribute('aria-hidden', 'true')
      const initial = person.id === everyone.id ? '@' : [...nickname][0]
      if (paintAvatar) paintAvatar(fallback, initial, person.avatar)
      else fallback.textContent = initial
      let label = nickname
      if (duplicates.get(nickname) > 1) {
        const occurrence = (seen.get(nickname) ?? 0) + 1
        seen.set(nickname, occurrence)
        label += '（同名 ' + occurrence + '）'
      }
      const copy = document.createElement('span')
      copy.textContent = label
      option.append(fallback, copy)
      option.addEventListener('pointerdown', (event) => event.preventDefault())
      option.addEventListener('click', () => select(person))
      return option
    })
    menu.replaceChildren(...options)
    menu.hidden = false
    field.setAttribute('aria-expanded', 'true')
    highlight()
  }
  field.addEventListener('beforeinput', (event) => {
    before = { start: native().selectionStart, end: native().selectionEnd, type: event.inputType }
  })
  field.addEventListener('input', () => {
    const old = draft()
    const next = value()
    if (old && old.text !== next) {
      const position = native().selectionStart
      const change = before
      if (!change || !Number.isInteger(position) || !Number.isInteger(change.start) ||
          !Number.isInteger(change.end) || /^(history|deleteByDrag|insertFromDrop)/u.test(change.type ?? '')) {
        drafts.set(groupId, { text: next, ranges: [] })
      } else {
        const deleting = change.start === change.end && /^delete/u.test(change.type ?? '')
        const start = deleting ? Math.min(change.start, position) : change.start
        const end = deleting ? start + Math.max(0, old.text.length - next.length) : change.end
        edit(next, start, end, position)
      }
    }
    before = undefined
    refresh()
  })
  field.addEventListener('compositionstart', () => { composing = true; close() })
  field.addEventListener('compositionend', () => { composing = false; refresh() })
  field.addEventListener('click', refresh)
  field.addEventListener('keyup', (event) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) refresh()
  })
  field.addEventListener('blur', close)
  document.addEventListener('pointerdown', (event) => {
    const path = event.composedPath()
    if (!path.includes(menu) && !path.includes(field)) close()
  })
  return {
    set(entry, selfId, available, supportsAll, avatarPainter) {
      const next = entry?.conversationId
      if (next !== groupId || !available) close()
      groupId = next
      const eligible = validId(selfId) && available && groupId?.startsWith('pet-group:')
      enabled = Boolean(eligible)
      members = eligible ? (entry.members ?? []).filter((person) => validId(person?.id) && person.id !== selfId) : []
      allowAll = Boolean(eligible && supportsAll && members.length)
      paintAvatar = avatarPainter
      if (query) refresh()
    },
    clear() { drafts.delete(groupId); close() },
    delete(id) { drafts.delete(id) },
    close,
    isOpen: () => !menu.hidden,
    payload() {
      const ids = selectedMentions()
      if (ids.includes(everyone.id)) return { mentionAll: true }
      return ids.length ? { mentionIds: ids.slice(0, max) } : {}
    },
    key(event) {
      if (!query || event.isComposing || event.keyCode === 229) return false
      if (event.key === 'Escape') close()
      else if (event.key === 'Enter' && !event.shiftKey) select(query.choices[index])
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        index = (index + (event.key === 'ArrowDown' ? 1 : -1) + query.choices.length) % query.choices.length
        highlight(true)
      } else return false
      event.preventDefault()
      return true
    },
  }
})(document.querySelector('#draft'), document.querySelector('#mention-picker'))

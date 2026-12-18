let activeConfirmation
let toastStack
const modalOrder = new Set()

function placeToasts() {
  if (!toastStack) return
  const modal = [...modalOrder].findLast(dialog => dialog.matches(':modal'))
  const layer = modal?.getRootNode().host || modal || document.body
  if (toastStack.parentElement === layer) return
  const visible = toastStack.matches(':popover-open')
  if (visible) toastStack.hidePopover()
  // Keep the same toast items and their original deadlines across modal transitions.
  if (toastStack.isConnected && typeof layer.moveBefore === 'function') layer.moveBefore(toastStack, null)
  else layer.append(toastStack)
  if (visible) toastStack.showPopover()
}

function trackModal(event) {
  const dialog = event.target
  if (dialog.localName !== 'dialog') return
  modalOrder.delete(dialog)
  if (event.newState === 'open') modalOrder.add(dialog)
  queueMicrotask(placeToasts)
}

document.addEventListener('beforetoggle', trackModal, true)

function confirm({ title, message, detail, confirmLabel, cancelLabel = '取消', destructive = false, dialog, trigger = document.activeElement, signal }) {
  if (activeConfirmation || signal?.aborted) return Promise.resolve(false)
  if (!dialog) {
    dialog = document.createElement('wa-dialog')
    dialog.className = 'pet-confirmation'
    dialog.innerHTML = '<strong data-message></strong><p data-detail></p><div slot="footer" class="pet-confirmation-actions"><button type="button" value="cancel" autofocus>取消</button><button type="button" data-accept></button></div>'
    document.body.append(dialog)
    dialog.dataset.temporary = ''
  }
  dialog.label = title
  dialog.querySelector('[data-message]').textContent = message
  const description = dialog.querySelector('[data-detail]')
  if (description) {
    description.textContent = detail || ''
    description.hidden = !detail
  }
  let close = dialog.querySelector('[data-pet-close]')
  if (!close) {
    close = document.createElement('button')
    close.type = 'button'
    close.slot = 'header-actions'
    close.setAttribute('data-pet-close', '')
    close.setAttribute('aria-label', '关闭确认')
    close.title = '关闭确认'
    dialog.append(close)
  }
  const cancel = dialog.querySelector('[value="cancel"]')
  const accept = dialog.querySelector('[data-accept]')
  cancel.textContent = cancelLabel
  cancel.classList.add('pet-button')
  cancel.dataset.tone = 'outline'
  accept.classList.add('pet-button')
  accept.dataset.tone = destructive ? 'danger' : 'primary'
  for (const control of [cancel, accept, close]) control.disabled = false
  cancel.hidden = !confirmLabel
  cancel.toggleAttribute('autofocus', Boolean(confirmLabel))
  accept.toggleAttribute('autofocus', !confirmLabel)
  accept.textContent = confirmLabel || '知道了'
  accept.toggleAttribute('data-danger', destructive)
  return new Promise(resolve => {
    let approved = false, closing = false, finished = false, imeEscape = false
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    const finish = () => {
      if (finished) return
      finished = true
      listeners.abort()
      signal?.removeEventListener('abort', dismiss)
      activeConfirmation = undefined
      placeToasts()
      if (dialog.hasAttribute('data-temporary')) dialog.remove()
      if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true })
      resolve(approved && !signal?.aborted)
    }
    const dismiss = () => {
      if (closing) return
      closing = true
      for (const control of [cancel, accept, close]) control.disabled = true
      if (dialog.open) dialog.open = false
      else finish()
    }
    activeConfirmation = { dialog, dismiss }
    accept.addEventListener('click', () => {
      if (!dialog.open || closing) return
      approved = Boolean(confirmLabel)
      dismiss()
    }, options)
    cancel.addEventListener('click', dismiss, options)
    close.addEventListener('click', dismiss, options)
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Intercept before Web Awesome's document shortcut or any underlying window.
      event.stopImmediatePropagation()
      if(event.isComposing||event.keyCode===229){
        imeEscape=true
        setTimeout(()=>{imeEscape=false},0)
        return
      }
      event.preventDefault()
      if (!event.repeat) dismiss()
    }, { ...options, capture: true })
    dialog.addEventListener('wa-hide', () => { closing = true }, options)
    dialog.addEventListener('wa-after-hide', finish, options)
    signal?.addEventListener('abort', dismiss, { once: true })
    void dialog.updateComplete.then(() => {
      if (closing) return
      const native=dialog.shadowRoot.querySelector('dialog')
      native.addEventListener('beforetoggle', trackModal, options)
      native.addEventListener('cancel',event=>{
        if(imeEscape){event.preventDefault();event.stopImmediatePropagation()}
      },{...options,capture:true})
      dialog.open = true
    }, finish)
  })
}

function toast(message, variant = 'success') {
  if (!message) return
  if (!toastStack) {
    toastStack = document.createElement('wa-toast')
    toastStack.placement = 'top-center'
    toastStack.className = 'pet-toast'
  }
  placeToasts()
  const stack = toastStack
  if ([...stack.children].some(item => item.variant === variant && item.textContent === message)) return
  const item = document.createElement('wa-toast-item')
  item.variant = variant
  item.duration = 0
  item.size = 's'
  item.textContent = message
  stack.prepend(item)
  const duration = variant === 'danger' || variant === 'warning' ? 2400 : 1500
  // The component's animation timer can stop when a toast is moved between dialogs.
  setTimeout(() => {
    item.remove()
    if (!stack.childElementCount && stack.matches(':popover-open')) stack.hidePopover()
  }, duration)
  const layer = toastStack.parentElement
  if (layer !== document.body) {
    // Web Awesome's live region is outside the modal and becomes inert while it is open.
    const announcement = document.createElement('span')
    announcement.className = 'pet-toast-announcement'
    announcement.setAttribute('role', variant === 'danger' ? 'alert' : 'status')
    layer.append(announcement)
    requestAnimationFrame(() => requestAnimationFrame(() => { announcement.textContent = message }))
    setTimeout(() => announcement.remove(), 1000)
  }
}

function callout(region, message = '', variant = 'danger') {
  region.textContent = message
  region.hidden = !message
  region.setAttribute('variant', variant)
}

globalThis.petFeedback = {
  confirm, toast, callout,
  dismiss(dialog) { if (activeConfirmation?.dialog === dialog) activeConfirmation.dismiss() },
  confirming() { return Boolean(activeConfirmation) },
}

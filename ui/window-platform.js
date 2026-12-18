// Synchronous before styles/body. The native builder supplies the platform.
const titlebarPlatform = window.__PET_NATIVE_TITLEBAR__ === true ? 'macos' : window.__PET_NATIVE_TITLEBAR__
if (titlebarPlatform === 'macos' || titlebarPlatform === 'windows') {
  document.documentElement.setAttribute('data-native-window-titlebar', titlebarPlatform)
  // A library already starts with a toolbar: move its existing brand image there,
  // instead of keeping a duplicated label row or hiding the logo.
  document.addEventListener('DOMContentLoaded', () => {
    const titlebar = document.querySelector('[data-window-controls]')
    const logo = titlebar?.querySelector(':scope > .pet-titlebar-icon')
    const slot = document.querySelector('[data-native-brand-slot]')
    if (slot && logo) {
      slot.prepend(logo)
      titlebar.setAttribute('data-brand-moved', '')
    }
  }, { once:true })
}

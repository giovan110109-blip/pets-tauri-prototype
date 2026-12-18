// Synchronous before styles/body. The native builder supplies the platform.
const titlebarPlatform = window.__PET_NATIVE_TITLEBAR__ === true ? 'macos' : window.__PET_NATIVE_TITLEBAR__
if (titlebarPlatform === 'macos' || titlebarPlatform === 'windows') {
  document.documentElement.setAttribute('data-native-window-titlebar', titlebarPlatform)
}

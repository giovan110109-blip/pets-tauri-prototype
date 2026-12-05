// Suppress the WebView's default menu in every desktop window. Do not stop
// propagation: the pet canvas still calls the app's own native menu handler.
window.addEventListener('contextmenu', event => event.preventDefault(), { capture: true })

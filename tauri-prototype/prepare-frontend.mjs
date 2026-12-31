import assert from 'node:assert/strict'
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = (file) => fileURLToPath(new URL(file, import.meta.url))
const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')
const presets = JSON.parse(readFileSync(here('../ui/quick-reminder-defaults.json'), 'utf8'))
// dist is exclusively generated for this Tauri app; don't carry stale files into a bundle.
rmSync(here('dist'), { recursive: true, force: true })
for (const dir of ['dist/ui', 'dist/assets/brand', 'dist/build']) mkdirSync(here(dir), { recursive: true })
for (const file of ['glass-heart.css', 'pet.css', 'pet.js', 'typing-bricks.js', 'desktop-appearance.js', 'desktop-popup-resize.css', 'pet-motion-data.js', 'football-ball.svg', 'theme.css', 'feedback.css', 'window-platform.js', 'window-chrome.js',
  'settings-hub.css', 'settings-controls.css', 'settings-hub.js', 'bubble.css', 'bubble.js', 'desk-panel.css', 'desk-panel.js', 'personal-reminders.css', 'personal-reminders.js','mcp-settings.css','mcp-settings.js','feedback-window.js','update-prompt.js','update-prompt.css', 'account.css', 'account.js', 'profile.css', 'profile.js', 'role-picker.js', 'role-picker.css', 'local-actions.js', 'local-actions.css',
  'local-actions-private.js', 'local-actions-preview.js', 'local-actions-receiving.js', 'local-actions-community.js', 'local-actions-reminders.js', 'pet-select.css', 'pet-select-chevron.svg', 'chat.css', 'chat.js', 'chat-presence.css', 'chat-presence.js',
  'chat-mentions.js', 'pet-social.css', 'pet-social.js', 'pet-social-art.js', 'social-album.js', 'games.js', 'game-plugins.js', 'games.css', 'game-gomoku.js', 'game-gomoku.css', 'game-draw.js', 'game-draw.css', 'pet-visitor.css','pet-visitor.js']) {
  copyFileSync(here('../ui/' + file), here('dist/ui/' + file))
}
mkdirSync(here('dist/ui/game-plugin-kit'),{recursive:true})
for (const file of ['developer-guide.md','developer-kit-v1.zip','develop-giovan-mini-game.zip']) {
  copyFileSync(here('../ui/game-plugin-kit/' + file), here('dist/ui/game-plugin-kit/' + file))
}
for (const file of ['spritesheet.webp', 'reminder-sprites.webp', 'reaction-sprites.webp', 'typing-sprites.webp',
  'icon.png', 'game-icons.png', 'brand/homepage-logo-compact.png']) {
  copyFileSync(here('../assets/' + file), here('dist/assets/' + file))
}
cpSync(here('../assets/social-v1'), here('dist/assets/social-v1'), { recursive:true })
for (const role of ['jingjing', 'xingjiuqi']) cpSync(here('../assets/roles/' + role), here('dist/assets/roles/' + role), { recursive: true })
writeFileSync(here('dist/build/quick-defaults.json'), JSON.stringify(presets.map(
  ([id,title,text]) => ({ id,title,text,enabled:true })
)))
buildSync({
  entryPoints: [here('../ui/chat-components.mjs')],
  outfile: here('dist/build/chat-controls.js'),
  bundle: true, minify: true, format: 'iife',
})
for (const [name, bridge] of Object.entries({ pet: 'pet-prototype-bridge.js', account: 'account-bridge.js', profile: 'account-bridge.js', 'role-picker': 'role-picker-bridge.js', 'local-actions':'action-library-bridge.js', chat:'chat-bridge.js', games:'games-bridge.js', bubble:'bubble-bridge.js', 'desk-panel':'desk-panel-bridge.js', 'settings-hub':'settings-hub-bridge.js', 'personal-reminders':'timers-bridge.js','pet-visitor':'visitor-bridge.js','mcp-settings':'mcp-bridge.js','feedback-window':'mcp-confirm-bridge.js','update-prompt':'update-bridge.js' })) {
  const html = readFileSync(here('../ui/' + name + '.html'), 'utf8')
  const marker = name === 'chat' ? '<script src="../build/chat-controls.js" defer></script>'
    : name === 'pet-visitor' ? '<script defer src="pet-visitor.js"></script>'
    : name === 'local-actions' ? '<script defer src="local-actions.js"></script>'
    : '<script src="' + name + '.js" defer></script>'
  assert.equal(html.split(marker).length, 2)
  // Tauri's CSP, not the Electron-only meta tag, controls renderer IPC.
  let page = html.replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/, '')
    .replace(marker, '<script src="' + bridge + '" defer></script>\n  ' + marker)
  if (name !== 'pet' && name !== 'pet-visitor' && name !== 'games') {
    page = page.replace('</head>', '  <link rel="stylesheet" href="desktop-popup-resize.css">\n  <script src="desktop-appearance.js" defer></script>\n</head>')
  }
  if (page.includes('data-window-controls')) {
    page = page.replace('<head>', '<head>\n  <script src="window-platform.js"></script>')
    page = page.replace('</head>', '  <script src="window-chrome.js" defer></script>\n</head>')
  }
  assert.ok(!page.includes('Content-Security-Policy'))
  writeFileSync(here('dist/ui/' + name + '.html'), page)
  copyFileSync(here(bridge), here('dist/ui/' + bridge))
}

// Synchronized with pesHome/src/admin/previewBundle.js. No package code runs during parsing.
// 此解析器只在 inert template 中构建文档。返回内容仅可设置到 allow-scripts 的 iframe srcdoc。
const MAX_FILES = 250
const MAX_TOTAL = 15 * 1024 ** 2
const MAX_ENTRY = 8 * 1024 ** 2
const MAX_DOCUMENT = 32 * 1024 ** 2

const MIME = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json',
  webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav',
}
const HTML = 'http://www.w3.org/1999/xhtml'
const SAFE_TAGS = new Set('a abbr article aside audio b blockquote br button canvas caption code col colgroup dd details div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input label legend li link main mark meter nav ol optgroup option output p picture pre progress q s samp script section select small source span strong style sub summary sup table tbody td textarea tfoot th thead time title tr track u ul var video wbr'.split(' '))
const ATTRS = new Set('abbr alt async autoplay checked class colspan controls data-date datetime decoding defer dir disabled for height hidden id kind label lang loading loop max maxlength media min minlength multiple muted open placeholder playsinline preload readonly rel reversed role rowspan scope selected size srclang start step tabindex title type value width'.split(' '))
const POLICY = "default-src 'none'; script-src data:; style-src data:; img-src data:; media-src data:; connect-src 'none'; child-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; manifest-src 'none'"

const fail = (message) => { throw new Error(message) }
const leaf = (part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(part) && !part.endsWith('.') && part.toLowerCase() !== 'node_modules'
const filePath = (path) => typeof path === 'string' && path.length <= 220 && path.split('/').every(leaf)
const ext = (path) => path.split('.').at(-1)
const utf8 = (base64) => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(base64), c => c.charCodeAt(0)))

function resolveRelative(path, from) {
  const ref = path.trim()
  if (!ref || ref.startsWith('/') || /[^A-Za-z0-9_.\/-]/.test(ref)) fail('预览仅支持包内的相对资源路径。')
  const result = from.split('/').slice(0, -1)
  for (const part of ref.split('/')) {
    if (part === '.') continue
    if (part === '..' && result.length) result.pop()
    else if (leaf(part)) result.push(part)
    else fail('相对资源路径超出游戏包或格式无效。')
  }
  return result.join('/')
}

function previewDocument(bundle) {
  if (!filePath(bundle?.entry) || ext(bundle.entry) !== 'html' || !Array.isArray(bundle.files) || bundle.files.length > MAX_FILES) fail('预览包格式或文件数不合规。')
  const files = new Map()
  const names = new Set()
  let total = 0, produced = 0
  for (const f of bundle.files) {
    if (!filePath(f?.path) || !Object.hasOwn(MIME, ext(f.path)) || f.mime !== MIME[ext(f.path)] || names.has(f.path.toLowerCase())
        || typeof f.base64 !== 'string' || f.base64.length > Math.ceil(MAX_ENTRY / 3) * 4 || f.base64.length % 4
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.base64)) fail('预览包包含无效或重复的文件。')
    const size = f.base64.length / 4 * 3 - (f.base64.endsWith('==') ? 2 : f.base64.endsWith('=') ? 1 : 0)
    if (size > MAX_ENTRY || (total += size) > MAX_TOTAL) fail('预览包超过 15 MiB 的解包限制。')
    names.add(f.path.toLowerCase())
    files.set(f.path, f)
  }

  const entry = files.get(bundle.entry)
  if (!entry || entry.base64.length > 700_000) fail('找不到游戏入口，或入口文件过大。')
  const markup = utf8(entry.base64)
  const vocabulary = document.createElement('template')
  // template 拥有独立的惰性文档；任何输入元素都不会插入后台 DOM 或在这里加载外部资源。
  vocabulary.innerHTML = markup

  const content = (mime, base64) => {
    produced += base64.length
    if (produced > MAX_DOCUMENT) fail('预览文档资源重复过多。')
    return 'data:' + mime + ';base64,' + base64
  }
  const resource = (path, from, prefix) => {
    const f = files.get(resolveRelative(path, from))
    if (!f || !prefix.some(p => f.mime.startsWith(p))) fail('游戏包缺少对应类型的本地资源。')
    return f
  }
  const media = (path, from, types) => {
    const f = resource(path, from, types)
    return content(f.mime, f.base64)
  }
  const stylesheet = (text, from) => {
    if (text.length > 1024 ** 2 || /@import\b/i.test(text)) fail('预览 CSS 需使用包内样式表，不支持 CSS @import。')
    const value = text.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^()\s]*))\s*\)/gi, (_, double, single, raw) =>
      'url("' + media(double ?? single ?? raw, from, ['image/', 'audio/']) + '")')
    // URI 重写以受限 data: 值进行，未识别的 CSS URL 仍由 iframe CSP 阻断。
    const bytes = new TextEncoder().encode(value)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return content('text/css', btoa(bin))
  }

  const nodes = [...vocabulary.content.querySelectorAll('*')]
  if (nodes.length > 4000) fail('游戏入口元素过多。')
  for (const node of nodes) {
    const tag = node.localName
    if (tag === 'meta') { node.remove(); continue }
    if (node.namespaceURI !== HTML || !SAFE_TAGS.has(tag)) fail('预览入口包含不支持的标签：' + tag.slice(0, 40))
    if (tag === 'style') {
      const style = vocabulary.ownerDocument.createElement('link')
      style.rel = 'stylesheet'
      style.href = stylesheet(node.textContent, bundle.entry)
      node.replaceWith(style)
      continue
    }
    for (const attr of [...node.attributes]) {
      const key = attr.name
      if (key === 'src' || key === 'href' || key === 'poster') continue
      if (!ATTRS.has(key) && !key.startsWith('aria-') && !key.startsWith('data-')) fail('预览入口包含不支持的属性：' + key.slice(0, 40))
    }
    if (node.hasAttribute('poster')) {
      if (tag !== 'video') fail('预览海报属性不适用于此标签。')
      node.setAttribute('poster', media(node.getAttribute('poster'), bundle.entry, ['image/']))
    }
    if (node.hasAttribute('href') && tag !== 'a' && tag !== 'link') fail('预览不支持此链接属性。')
    if (node.hasAttribute('src') && !['script', 'img', 'audio', 'video', 'source'].includes(tag)) fail('预览不支持此资源属性。')
    if (tag === 'script') {
      const type = node.getAttribute('type')
      if (!node.hasAttribute('src') || node.textContent.trim() || (type && !['text/javascript', 'application/javascript'].includes(type))) fail('预览仅支持包内普通 JavaScript 文件，不支持内联脚本或模块。')
      node.setAttribute('src', media(node.getAttribute('src'), bundle.entry, ['text/javascript']))
    } else if (tag === 'link') {
      if (node.getAttribute('rel')?.toLowerCase() !== 'stylesheet' || !node.hasAttribute('href')) fail('预览链接仅支持包内 CSS 样式表。')
      const css = resource(node.getAttribute('href'), bundle.entry, ['text/css'])
      node.setAttribute('href', stylesheet(utf8(css.base64), css.path))
    } else if (tag === 'a' && node.hasAttribute('href')) {
      if (!/^#[A-Za-z0-9_-]*$/.test(node.getAttribute('href'))) fail('预览不能打开外部页面或其它文档。')
    } else if (node.hasAttribute('src')) {
      const types = tag === 'img' || (tag === 'source' && node.parentElement?.localName === 'picture')
        ? ['image/'] : ['audio/']
      node.setAttribute('src', media(node.getAttribute('src'), bundle.entry, types))
    }
  }
  const body = vocabulary.innerHTML
  if (body.length > MAX_DOCUMENT) fail('预览文档过大。')
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + POLICY
    + '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>'
    + body + '</body></html>'
}

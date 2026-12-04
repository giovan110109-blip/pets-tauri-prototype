#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseManualRelease, isNewerRelease } = require('../build/manual-update.js')

async function verify() {
  const [platform, installed, installerPath, manifestPath, extra] = process.argv.slice(2)
  if (!['windows', 'macos'].includes(platform) || !installed || !installerPath || !manifestPath || extra) {
    throw new Error('用法：node scripts/verify-update-candidate.cjs <windows|macos> <上一版本> <安装包路径> <latest.yml 路径>')
  }
  const manifestStat = await fs.promises.stat(manifestPath)
  if (!manifestStat.isFile() || manifestStat.size > 128 * 1024) throw new Error('更新清单无效或超过 128 KiB')
  const release = parseManualRelease(await fs.promises.readFile(manifestPath, 'utf8'), platform)
  if (!isNewerRelease(release.version, installed)) throw new Error('清单版本无效，或没有高于已安装版本')
  if (path.basename(installerPath) !== release.fileName) throw new Error('安装包文件名与更新清单不一致')
  const installer = await fs.promises.open(installerPath, 'r')
  try {
    const st = await installer.stat()
    if (!st.isFile() || st.size !== release.size) throw new Error('安装包大小与清单不一致')
    if (platform === 'windows') {
      const header = Buffer.alloc(64)
      if ((await installer.read(header, 0, header.length, 0)).bytesRead !== header.length || header.toString('ascii', 0, 2) !== 'MZ') {
        throw new Error('Windows 文件没有有效的 MZ 文件头')
      }
      const offset = header.readUInt32LE(0x3c), sig = Buffer.alloc(4)
      if (offset < header.length || offset > st.size - sig.length ||
          (await installer.read(sig, 0, sig.length, offset)).bytesRead !== sig.length || sig.readUInt32LE(0) !== 0x4550) {
        throw new Error('Windows 文件没有有效的 PE 签名')
      }
    } else {
      const sig = Buffer.alloc(4)
      if (st.size < 512 || (await installer.read(sig, 0, sig.length, st.size - 512)).bytesRead !== sig.length || sig.toString('ascii') !== 'koly') {
        throw new Error('Mac 文件没有有效的 DMG 文件尾')
      }
    }
    const sha = createHash('sha512')
    let size = 0
    for await (const chunk of installer.createReadStream({ start: 0, autoClose: false })) {
      size += chunk.length
      if (size > release.size) throw new Error('校验中途安装包大小变更')
      sha.update(chunk)
    }
    if (size !== release.size || sha.digest('base64') !== release.sha512) throw new Error('安装包 SHA-512 或大小校验不通过')
    console.log(`已校验 ${platform} ${installed} → ${release.version}：${release.fileName}，${size} bytes`)
    console.log('只验证清单和文件内容，未执行真机安装。')
  } finally {
    await installer.close()
  }
}

verify().catch(error => { console.error(error.message); process.exitCode = 1 })

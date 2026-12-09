import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = 'https://github.com/giovan110109-blip/pets-releases/releases/download/'
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const limit = 250 * 1024 * 1024

function decode(source) {
  const bytes = Buffer.from(source, 'base64')
  if (!bytes.length || bytes.toString('base64') !== source) throw Error('无效的签名数据。')
  return bytes
}
export async function verifyArtifact(path, publicKey, version) {
  const info = await lstat(path)
  if (!info.isFile() || info.size < 1 || info.size > limit) throw Error('更新包不是有效大小的普通文件。')
  const signaturePath = path + '.sig'
  const metadata = await lstat(signaturePath)
  if (!metadata.isFile() || metadata.size > 4096) throw Error('更新签名无效。')
  const signature = (await readFile(signaturePath, 'utf8')).trim()
  const publicData = decode(publicKey).toString('utf8').split(/\r?\n/)
  const sigData = decode(signature).toString('utf8').trimEnd().split(/\r?\n/)
  const key = decode(publicData[1] ?? '')
  const record = decode(sigData[1] ?? '')
  const comment = sigData[2]?.match(/^trusted comment: (.*)$/)?.[1]
  const global = decode(sigData[3] ?? '')
  if (key.length !== 42 || key.subarray(0,2).toString() !== 'Ed' ||
      record.length !== 74 || record.subarray(0,2).toString() !== 'ED' ||
      !record.subarray(2,10).equals(key.subarray(2,10)) || !comment || global.length !== 64) {
    throw Error('签名格式或公钥不匹配。')
  }
  const trustedVersion = comment.split('\t').find(field => field.startsWith('version:'))?.slice(8)
  if (trustedVersion !== version) throw Error('更新包签名版本与发布版本不一致：' + basename(path))
  const pub = createPublicKey({ key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key.subarray(10)]),format:'der',type:'spki' })
  const signingBytes = record.subarray(10)
  const hash = createHash('blake2b512')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (!verify(null,hash.digest(),pub,signingBytes) ||
      !verify(null,Buffer.concat([signingBytes,Buffer.from(comment)]),pub,global)) throw Error('更新包签名无法通过验签：' + basename(path))
  return signature
}
export async function makeManifest(version, macPath, winPath, publicKey) {
  if (!versionPattern.test(version) || !macPath.endsWith('.app.tar.gz') || !winPath.endsWith('.exe')) {
    throw Error('用法：npm run update:manifest -- 版本 Mac更新包.app.tar.gz Windows安装包.exe [输出目录]')
  }
  const [mac,win]=await Promise.all([verifyArtifact(macPath,publicKey,version),verifyArtifact(winPath,publicKey,version)])
  const prefix=repo+'v'+version+'/'
  return {version,platforms:{
    'darwin-aarch64':{url:prefix+'Pets-Tauri-'+version+'-arm64.app.tar.gz',signature:mac},
    'windows-x86_64':{url:prefix+'Pets-Setup-'+version+'-x64.exe',signature:win},
  }}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [version,mac,win,dir='.']=process.argv.slice(2)
  const config=JSON.parse(await readFile(new URL('./tauri.conf.json',import.meta.url),'utf8'))
  try {
    const data=await makeManifest(version ?? '',mac ?? '',win ?? '',config.plugins.updater.pubkey)
    const output=resolve(dir,'latest.json')
    await writeFile(output,JSON.stringify(data,null,2)+'\n',{flag:'wx'})
    console.log('已验签并写入 '+output)
    for (const target of Object.values(data.platforms)) console.log('GitHub 附件名：'+basename(target.url))
  } catch (error) {
    console.error(error.code==='EEXIST'?'latest.json 已存在，未覆盖。':error.message)
    process.exitCode=1
  }
}


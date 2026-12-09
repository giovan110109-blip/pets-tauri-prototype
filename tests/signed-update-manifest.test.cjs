const test=require('node:test')
const assert=require('node:assert/strict')
const { createHash, generateKeyPairSync, sign }=require('node:crypto')
const { mkdtemp, writeFile, rm }=require('node:fs/promises')
const { join }=require('node:path')
const { tmpdir }=require('node:os')

test('release manifest accepts the two verified platform assets and rejects tampering or version swaps',async()=>{
  const {makeManifest}=await import('../tauri-prototype/signed-update-manifest.mjs')
  const tmp=await mkdtemp(join(tmpdir(),'pets-signed-manifest-'))
  try{
    const {privateKey,publicKey}=generateKeyPairSync('ed25519')
    const id=Buffer.alloc(8,3)
    const pubRecord=Buffer.concat([Buffer.from('Ed'),id,publicKey.export({format:'der',type:'spki'}).subarray(-32)])
    const pub=Buffer.from('untrusted comment: test\n'+pubRecord.toString('base64')+'\n').toString('base64')
    async function fixture(file,version,bytes){
      const artifact=Buffer.from(bytes)
      await writeFile(file,artifact)
      const raw=sign(null,createHash('blake2b512').update(artifact).digest(),privateKey)
      const comment='timestamp:0\tversion:'+version
      const record=Buffer.concat([Buffer.from('ED'),id,raw])
      const global=sign(null,Buffer.concat([raw,Buffer.from(comment)]),privateKey)
      await writeFile(file+'.sig',Buffer.from('untrusted comment: test\n'+record.toString('base64')+
        '\ntrusted comment: '+comment+'\n'+global.toString('base64')+'\n').toString('base64'))
    }
    const mac=join(tmp,'test.app.tar.gz'), win=join(tmp,'test.exe')
    await fixture(mac,'1.2.3','non-executable Mac fixture')
    await fixture(win,'1.2.3','non-executable Windows fixture')
    const data=await makeManifest('1.2.3',mac,win,pub)
    assert.match(data.platforms['darwin-aarch64'].url,/\/v1\.2\.3\/Pets-Tauri-1\.2\.3-arm64\.app\.tar\.gz$/)
    assert.match(data.platforms['windows-x86_64'].url,/\/v1\.2\.3\/Pets-Setup-1\.2\.3-x64\.exe$/)
    await assert.rejects(makeManifest('1.2.4',mac,win,pub),/版本/)
    await writeFile(win,'changed Windows fixture')
    await assert.rejects(makeManifest('1.2.3',mac,win,pub),/验签/)
  }finally{await rm(tmp,{recursive:true,force:true})}
})


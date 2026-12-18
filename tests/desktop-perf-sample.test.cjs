'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process')
const cli=path.join(__dirname,'desktop-perf-sample.cjs')
const {pidsOf,macRows,readOS,snapshot,capture,compare}=require(cli)
const row=(pid,rss=1048576,cpuMs=0,identity='birth')=>({pid,rss,cpuMs,identity})
test('mac supports minutes, hours, days, whitespace and hundredths; never parses other process fields',()=>{
  const [m,h,d]=macRows(' 53 Thu Dec  3 11:42:03 2026   0:01.25  1024\n 4 Thu Dec  3 11:42:03 2026 1:02:03.50 1\n 5 Thu Dec  3 11:42:03 2026 2-01:00:00 1')
  assert.equal(m.cpuMs,1250);assert.equal(m.rss,1048576);assert.equal(h.cpuMs,3723500);assert.equal(d.cpuMs,49*60*60*1000)
  assert.throws(()=>macRows('bogus'))
})
test('Windows reads CPU time and working set only for explicit numeric PIDs',()=>{
  const rows=readOS([25,26],'win32',(bin,args)=>{
    assert.equal(bin,'powershell.exe');assert.match(args.at(-1),/Get-Process -Id 25,26 /)
    assert.doesNotMatch(args.at(-1),/CommandLine|Path|Get-WinEvent|UserName|Responding/)
    return '\ufeff[{"pid":25,"identity":"a","cpuMs":123,"rss":1048576},{"pid":26,"identity":"b","cpuMs":124,"rss":10}]'
  })
  assert.equal(rows[1].pid,26)
  for(const xs of [['1;whoami'],[1,1],[-1],[],[2147483648]])assert.throws(()=>pidsOf(xs))
})
test('missing/recycled PID, invalid measurements and CPU rollback invalidate a run',()=>{
  const base=snapshot([row(7,16,40),row(5,20,80)],[5,7])
  assert.deepEqual(base.map(x=>x.pid),[5,7])
  for(const bad of [base.slice(1),[row(5,20,80,'replacement'),base[1]],[row(5,20,70),base[1]],[row(5,NaN,90),base[1]]])
    assert.throws(()=>snapshot(bad,[5,7],base))
})
test('synthetic entire ten minutes exercise sampler, CPU weighted by elapsed wall time; no application is launched',async()=>{
  let clock=0
  const m=await capture({pids:[1,2],read:()=>[row(1,1048576,clock*0.25),row(2,1048576,clock*0.5)],now:()=>clock,sleep:async n=>{clock+=n},stepMs:5000,durationMs:600000})
  assert.deepEqual(m,{elapsedMs:600000,sampleCount:121,cpuMeanPct:75,cpuPeakIntervalPct:75,rssMeanMiB:2,rssPeakMiB:2})
})
test('suspend gap, process exit and long collection do not produce completed observations',async()=>{
  for(const fault of ['sleep','blocked','exit']){
    let clock=0,invocations=0
    await assert.rejects(capture({pids:[3],now:()=>clock,sleep:async n=>clock+=n+(fault==='sleep'?70000:0),stepMs:5000,durationMs:10000,
      read:()=>{if(fault==='blocked')clock+=7000;return fault==='exit'&&invocations++ ? []:[row(3)]}}))
  }
})
const report=(id,cpu)=>({schema:1,platform:'darwin',arch:'arm64',osRelease:'unit',scenario:'idle',seconds:600,interval:5,pidCount:1,runId:id,
  metrics:{elapsedMs:600000,sampleCount:121,cpuMeanPct:cpu,cpuPeakIntervalPct:cpu,rssPeakMiB:5,rssMeanMiB:3}})
test('comparison rejects wrong scenarios, same run, short capture and invalid metrics',()=>{
  const a=report('a',8),b=report('b',4)
  for(const bad of [a,{...b,scenario:'game'},{...b,pidCount:2},{...b,metrics:{...b.metrics,sampleCount:4}},{...b,metrics:{...b.metrics,cpuMeanPct:NaN}}])assert.throws(()=>compare(a,bad))
})
test('CLI pair compares aggregate observations with correct units; missing evidence stays null and cannot be misattributed',t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'pet-perf-fixture-'))
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}))
  const files=['a','b','oa','ob'].map(n=>path.join(d,n+'.json'))
  const write=(i,data)=>fs.writeFileSync(files[i],JSON.stringify(data))
  const call=(...xs)=>spawnSync(process.execPath,[cli,'compare',...xs],{encoding:'utf8'})
  write(0,report('a',8));write(1,report('b',4))
  let res=call(...files.slice(0,2));assert.equal(res.status,0);assert.equal(JSON.parse(res.stdout).metrics.requestCount.delta,null)
  write(2,{runId:'a',requestCount:100,duplicateNotices:0,messageLatenciesMs:[10,20,31,40]})
  write(3,{runId:'b',requestCount:92,duplicateNotices:0,messageLatenciesMs:[]})
  res=call(...files);assert.equal(res.status,0)
  let out=JSON.parse(res.stdout);assert.deepEqual(out.metrics.cpuMeanPct,{before:8,after:4,delta:-4});assert.equal(out.metrics.requestCount.delta,-8)
  assert.deepEqual(out.metrics.duplicateNotices,{before:0,after:0,delta:0});assert.deepEqual(out.metrics.messageLatencyP95Ms,{before:40,after:null,delta:null})
  write(2,{runId:'b',duplicateNotices:0});assert.notEqual(call(...files).status,0)
  write(2,{runId:'a',duplicateNotices:-1});assert.notEqual(call(...files).status,0)
})

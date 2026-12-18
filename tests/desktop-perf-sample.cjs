// Offline, opt-in profiling CLI. Not imported or executed by the desktop application.
'use strict'
const {execFileSync}=require('node:child_process')
const {readFileSync,writeFileSync,existsSync}=require('node:fs')
const {performance}=require('node:perf_hooks')
const {randomUUID}=require('node:crypto')
const os=require('node:os')

const scenarios=['idle','chat','game','minimized','reconnect']
const seconds=600, interval=5
const usage='sample <idle|chat|game|minimized|reconnect> <output.json> <PID> [PID …] | compare <baseline.json> <candidate.json> [baseline-observations.json candidate-observations.json]'
function check(b,s){if(!b)throw new Error(s)}
function number(x){return typeof x==='number'&&Number.isFinite(x)&&x>=0}
function pidsOf(args){
  check(args.length>0&&args.length<=32&&args.every(x=>/^[1-9]\d{0,9}$/.test(String(x))&&Number(x)<=2147483647),'需提供 1–32 个明确的进程 PID')
  const pids=args.map(Number)
  check(new Set(pids).size===pids.length,'PID 不可重复')
  return pids
}
function macRows(text){
  return text.trim().split(/\r?\n/).filter(Boolean).map(l=>{
    const m=l.trim().match(/^(\d+)\s+([a-z]{3}\s+[a-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d\d)(?:\.(\d+))?\s+(\d+)$/i)
    check(m,'无法解析 ps 记录，已停止而非填零')
    const cpu=((Number(m[3]||0)*24+Number(m[4]||0))*60+Number(m[5]))*60+Number(m[6])+Number('0.'+(m[7]||0))
    return {pid:Number(m[1]),identity:m[2],cpuMs:cpu*1000,rss:Number(m[8])*1024}
  })
}
function winRows(output){
  const data=JSON.parse(output.replace(/^\uFEFF/,''))
  return (Array.isArray(data)?data:[data]).map(p=>({pid:p.pid,identity:p.identity,cpuMs:p.cpuMs,rss:p.rss}))
}
function readOS(pids,platform=process.platform,run=execFileSync){
  pids=pidsOf(pids)
  const opts={encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:256*1024,env:{...process.env,LC_ALL:'C'}}
  if(platform==='darwin')return macRows(run('/bin/ps',['-p',pids.join(','),'-o','pid=','-o','lstart=','-o','time=','-o','rss='],opts))
  if(platform==='win32'){
    const command="$ErrorActionPreference='Stop'; $rows=@(Get-Process -Id "+pids.join(',')+" | ForEach-Object { [pscustomobject]@{pid=$_.Id;identity=$_.StartTime.ToUniversalTime().Ticks.ToString();cpuMs=$_.TotalProcessorTime.TotalMilliseconds;rss=$_.WorkingSet64} }); ConvertTo-Json -Compress -InputObject $rows"
    return winRows(run('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',command],opts))
  }
  throw new Error('仅支持 macOS 和 Windows')
}
function snapshot(rows,pids,previous){
  check(rows.length===pids.length,'指定进程已退出或无权限；该轮无法比较')
  const map=new Map(rows.map(r=>[r.pid,r]))
  return pids.map((pid,i)=>{
    const r=map.get(pid)
    check(r&&typeof r.identity==='string'&&r.identity.length&&number(r.cpuMs)&&number(r.rss),'缺少进程、CPU 或内存读数')
    if(previous)check(previous[i].identity===r.identity&&r.cpuMs>=previous[i].cpuMs,'进程重启、PID 已复用或 CPU 计数回退')
    return r
  })
}
function summarize(samples,stepMs){
  check(samples.length>=2,'样本不足')
  let cpuMs=0,memTime=0,cpuPeak=0,rssPeak=0
  for(let i=0;i<samples.length;i++){
    const curr=samples[i],rss=curr.rows.reduce((s,r)=>s+r.rss,0)
    rssPeak=Math.max(rssPeak,rss)
    if(!i)continue
    const prev=samples[i-1],dt=curr.t-prev.t
    check(dt>0&&dt<=stepMs*2,'采样间隔异常（电脑休眠或忙碌）；本轮不计入对照')
    const cpu=curr.rows.reduce((s,r,j)=>s+r.cpuMs-prev.rows[j].cpuMs,0)
    cpuMs+=cpu;cpuPeak=Math.max(cpuPeak,cpu/dt*100)
    memTime+=dt*(rss+prev.rows.reduce((s,r)=>s+r.rss,0))/2
  }
  const elapsedMs=samples.at(-1).t-samples[0].t
  return {elapsedMs,sampleCount:samples.length,cpuMeanPct:100*cpuMs/elapsedMs,cpuPeakIntervalPct:cpuPeak,rssMeanMiB:memTime/elapsedMs/1048576,rssPeakMiB:rssPeak/1048576}
}
async function capture({pids,read,now,sleep,stepMs,durationMs}){
  const samples=[]
  async function next(){
    const before=now(),rows=await read(pids),after=now()
    check(after-before<stepMs,'单次读取耗时过长，不能可靠采样')
    samples.push({t:(before+after)/2,rows:snapshot(rows,pids,samples.at(-1)?.rows)})
  }
  await next()
  const start=samples[0].t
  for(let k=1;k<=Math.ceil(durationMs/stepMs);k++){
    await sleep(Math.max(0,start+Math.min(k*stepMs,durationMs)-now()))
    await next()
  }
  const r=summarize(samples,stepMs)
  check(r.elapsedMs>=durationMs-stepMs/2&&r.elapsedMs<=durationMs+stepMs,'未测足指定时长')
  return r
}
const fields=['cpuMeanPct','cpuPeakIntervalPct','rssMeanMiB','rssPeakMiB','requestCount','messageLatencyP50Ms','messageLatencyP95Ms','duplicateNotices']
function observations(path,run){
  if(!path)return {}
  const x=JSON.parse(readFileSync(path,'utf8'));check(x.runId===run.runId,'观察数据的 runId 与采样轮次不符')
  const o={}
  for(const key of ['requestCount','duplicateNotices']){
    if(x[key]!=null){check(Number.isSafeInteger(x[key])&&x[key]>=0,'观察计数必须为非负整数');o[key]=x[key]}
  }
  if(x.messageLatenciesMs!=null){
    const a=x.messageLatenciesMs;check(Array.isArray(a)&&a.every(number),'延迟必须是同一时钟下的毫秒样本')
    if(a.length){const s=[...a].sort((a,b)=>a-b);o.messageLatencyP50Ms=s[Math.ceil(.5*s.length)-1];o.messageLatencyP95Ms=s[Math.ceil(.95*s.length)-1]}
    o.latencySampleCount=a.length
  }
  return o
}
function compare(a,b,oa={},ob={}){
  for(const k of ['schema','platform','arch','osRelease','scenario','seconds','interval','pidCount'])check(a[k]===b[k],'两个报告条件不一致：'+k)
  for(const r of [a,b]){
    check(r.schema===1&&scenarios.includes(r.scenario)&&r.seconds===seconds&&r.interval===interval&&typeof r.runId==='string'&&r.runId&&r.pidCount>0&&r.metrics?.sampleCount===121&&Math.abs(r.metrics.elapsedMs-600000)<=5000,'不是完整的十分钟报告')
    check(fields.slice(0,4).every(k=>number(r.metrics[k])),'报告缺少 CPU 或内存读数')
  }
  check(a.runId!==b.runId,'不可拿同一轮数据当两版对照')
  const metrics={}
  for(const k of fields){
    const before=(oa[k]??a.metrics[k])??null,after=(ob[k]??b.metrics[k])??null
    metrics[k]={before,after,delta:before!=null&&after!=null?after-before:null}
  }
  return {scenario:a.scenario,baseline:a.runId,candidate:b.runId,metrics,latencySampleCounts:[oa.latencySampleCount??null,ob.latencySampleCount??null],note:'delta 是候选减基线；CPU 为百分点。null 表示未测。需人工确认同机、同负载、同进程范围。'}
}
async function main(args){
  const [mode,...rest]=args
  if(mode==='sample'){
    const [scenario,out,...xs]=rest
    check(scenarios.includes(scenario)&&out,usage)
    const pids=pidsOf(xs);check(!existsSync(out),'输出文件已存在，拒绝覆盖')
    const runId=randomUUID()
    console.error('仅采样指定 PID，不启动桌宠。场景 '+scenario+'；runId '+runId+'；十分钟后写入 '+out)
    const metrics=await capture({pids,read:readOS,now:()=>performance.now(),sleep:ms=>new Promise(r=>setTimeout(r,ms)),stepMs:interval*1000,durationMs:seconds*1000})
    const report={schema:1,runId,scenario,seconds,interval,platform:process.platform,arch:process.arch,osRelease:os.release(),pidCount:pids.length,metrics}
    writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});return
  }
  if(mode==='compare'&&(rest.length===2||rest.length===4)){
    const [a,b]=rest.slice(0,2).map(f=>JSON.parse(readFileSync(f,'utf8')))
    console.log(JSON.stringify(compare(a,b,observations(rest[2],a),observations(rest[3],b)),null,2));return
  }
  if(mode==='--help'||mode==='-h'){console.log(usage);return}
  throw new Error(usage)
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1})
module.exports={pidsOf,macRows,winRows,readOS,snapshot,summarize,capture,compare,observations}

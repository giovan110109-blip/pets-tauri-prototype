#!/usr/bin/env python3
"""Local packaging only. Reads data, never executes the game's JS. Python 3.8+."""
import argparse, json, os, re, stat, sys, tempfile, zipfile
from pathlib import Path, PurePosixPath
MB=1024*1024
EXT={'.html','.css','.js','.json','.png','.webp','.jpg','.jpeg','.ogg','.mp3','.wav'}
def check(value, message):
    if not value: raise ValueError(message)
def props(obj, keys, name):
    check(type(obj) is dict and set(obj)==set(keys.split()), name+' 字段与约定不一致')
def bound(x, lo, hi, name):
    check(type(x) is int and lo<=x<=hi, name+' 超出范围')
def safe_path(name):
    return len(name)<=220 and all(re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}',p) and p.lower()!='node_modules' for p in name.split('/'))
def resource_map(value):
    check(type(value) is dict and 1<=len(value)<=32,'需要 1–32 项资源、动作或变化')
    for name in value:
        check(re.fullmatch('[a-z][a-zA-Z0-9_]{0,31}',name) and name not in ('constructor','prototype'),'资源或动作名无效')
def check_resources(cfg):
    props(cfg,'resources actions','config')
    resources=cfg['resources']
    resource_map(resources);resource_map(cfg['actions'])
    for item in resources.values():
        props(item,'scope initial max','resource')
        check(item['scope'] in ('shared','personal'),'scope 无效')
        bound(item['max'],1,1000000,'max');bound(item['initial'],0,item['max'],'initial')
    for action in cfg['actions'].values():
        props(action,'changes cooldownSeconds','action')
        bound(action['cooldownSeconds'],0,86400,'cooldownSeconds')
        resource_map(action['changes'])
        for name,delta in action['changes'].items():
            check(name in resources and delta!=0,'资源未声明或变化为零')
            limit=resources[name]['max']
            bound(delta,-limit,limit,'changes')
def check_manifest(m, names):
    props(m,'schemaVersion id version name description entry cover players mode hostApi rules','manifest')
    for key in ('schemaVersion','hostApi'): bound(m[key],1,1,key)
    check(isinstance(m['id'],str) and 1<=len(m['id'])<=48 and re.fullmatch('[a-z][a-z0-9-]*',m['id']) and m['id'] not in {'gomoku','draw','you-draw','draw-guess','guess','draw-game','constructor','prototype','to-string'},'id 不可用')
    check(isinstance(m['version'],str) and re.fullmatch(r'(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})',m['version'],re.ASCII),'version 须为 x.y.z')
    check(isinstance(m['name'],str) and 1<=len(m['name'].strip())<=60 and isinstance(m['description'],str) and len(m['description'])<=300,'名称或说明不符合长度限制')
    props(m['players'],'min max','players')
    for p in m['players'].values(): bound(p,2,2,'players')
    check(isinstance(m['mode'],str) and re.fullmatch(r'[a-z][a-z0-9-]*',m['mode']),'mode 无效')
    for key,ex in [('entry',{'.html'}),('cover',{'.webp','.png','.jpg','.jpeg'})]:
        path=m[key];check(isinstance(path,str) and safe_path(path) and PurePosixPath(path).suffix in ex and path in names,key+' 指向无效资源')
    props(m['rules'],'template config','rules')
    template=m['rules']['template'];cfg=m['rules']['config']
    if template=='resources@1':
        check(m['mode']=='cooperative','资源模板应使用 cooperative')
        check_resources(cfg);return
    if template=='shared-care@1':
        check(m['mode']=='shared-care','照顾模板应使用 shared-care');props(cfg,'species growthTarget cooldownSeconds','config')
        check(cfg['species'] in ('tree','flower','pet'),'species 不可用');bound(cfg['growthTarget'],2,200,'growthTarget');bound(cfg['cooldownSeconds'],5,86400,'cooldownSeconds');return
    check(template=='connect-n@1','本地套件尚无此模板，先核对后台注册表并更新校验配置')
    check(m['mode']=='turn-based','连棋模板应使用 turn-based')
    cfg=m['rules']['config'];props(cfg,'columns rows connect turnSeconds','config')
    for key in ('columns','rows'): bound(cfg[key],4,12,key)
    bound(cfg['connect'],3,min(cfg['rows'],cfg['columns']),'connect')
    bound(cfg['turnSeconds'],15,300,'turnSeconds')
def files(root):
    root=Path(root);check(root.is_dir() and not root.is_symlink(),'目录不存在或为符号链接')
    paths={}; folded=set(); total=0
    for path in sorted(root.rglob('*')):
        name=path.relative_to(root).as_posix()
        check(not path.is_symlink() and safe_path(name),'不支持的文件路径：'+name)
        if path.is_dir(): continue
        check(path.is_file() and path.suffix in EXT,'不接受：'+name)
        check(name.casefold() not in folded,'存在大小写重复路径：'+name)
        check(path.stat().st_size<=8*MB,'单一资源超过 8 MiB：'+name)
        folded.add(name.casefold());total+=path.stat().st_size;paths[name]=path
        check(len(paths)<=500 and total<=60*MB,'超过 500 文件或 60 MiB 解包大小')
    check('manifest.json' in paths and paths['manifest.json'].stat().st_size<=16*1024,'根目录需要不超过 16 KiB 的 manifest.json')
    m=json.loads(paths['manifest.json'].read_text(encoding='utf-8'))
    check_manifest(m,paths);return paths,m
def write_zip(out, entries):
    with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name,data in sorted(entries.items()):
            info=zipfile.ZipInfo(name,date_time=(2026,1,1,0,0,0))
            info.create_system=3;info.external_attr=(stat.S_IFREG|0o644)<<16;info.compress_type=zipfile.ZIP_DEFLATED
            z.writestr(info,data)
def pack(root,out):
    root=Path(root).resolve(); out=Path(out).resolve()
    check(root not in out.parents and root!=out,'输出必须在输入目录之外')
    check(not out.exists(),'输出文件已存在，请换文件名或新目录')
    paths,m=files(root);fd,tmp=tempfile.mkstemp(dir=out.parent,suffix='.zip');os.close(fd)
    try:
        write_zip(tmp,{name:path.read_bytes() for name,path in paths.items()})
        check(Path(tmp).stat().st_size<=20*MB,'ZIP 超过 20 MiB')
        # Hard-link only if destination does not exist; never clobber another package.
        try: os.link(tmp,out)
        except OSError:
            with out.open('xb') as dest, open(tmp,'rb') as src:
                import shutil
                shutil.copyfileobj(src,dest)
    finally: Path(tmp).unlink(missing_ok=True)
    return m
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('command',choices=['check','pack']);p.add_argument('folder');p.add_argument('output',nargs='?');a=p.parse_args()
    try:
        if a.command=='pack':
            check(bool(a.output),'pack 需要输出文件路径');m=pack(a.folder,a.output)
        else: _,m=files(a.folder)
        print(m['id'],m['version'],'OK')
    except (ValueError,OSError,KeyError) as err: sys.exit(str(err))

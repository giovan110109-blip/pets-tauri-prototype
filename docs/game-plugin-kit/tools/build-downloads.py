# Rebuild only three publicly downloadable developer resources (not app installers).
import importlib.util, os, sys, struct, zlib
from pathlib import Path
from io import BytesIO
sys.dont_write_bytecode=True
base=Path(__file__).resolve().parent.parent
dest=base.parent.parent/'ui'/'game-plugin-kit'
spec=importlib.util.spec_from_file_location('kit_pack',base/'tools'/'package.py')
pkg=importlib.util.module_from_spec(spec);spec.loader.exec_module(pkg)
def make_cover(tree=False):
    import math
    w,h=280,168
    rows=[]
    for y in range(h):
        row=bytearray()
        for x in range(w):
            color=(250-16*y//h,238-17*y//h,213-17*y//h)
            if 26<=x<254 and 21<=y<147:
                color=(42,77,101)
                for i in range(7):
                    for j in range(4):
                        dx=x-(44+32*i);dy=y-(38+30*j);d=dx*dx+dy*dy
                        if d<=105:color=(242,151,76) if i==j else ((137,193,211) if (i+j)%5==0 else (231,224,209))
                        if i==j and 14<=d<=23:color=(125,62,29)
            if tree:
                color=(228,242,231) if y<129 else (171,194,145)
                if 134<=x<=145 and 70<=y<=138:color=(131,89,59)
                if ((x-140)/56)**2+((y-66)/50)**2 <=1:color=(113,163,101) if x+y<201 else (81,137,88)
                if (x-119)**2+(y-54)**2<60:color=(208,221,139)
            row.extend(color)
        rows.append(b'\0'+row)
    def chunk(t,data):return struct.pack('>I',len(data))+t+data+struct.pack('>I',zlib.crc32(t+data)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows),9))+chunk(b'IEND',b'')
def artifact(mapping):
    b=BytesIO();pkg.write_zip(b,mapping);return b.getvalue()
def main():
    dest.mkdir(parents=True,exist_ok=True)
    game=base/'examples'/'four-in-a-row'
    (game/'assets'/'cover.png').write_bytes(make_cover())
    paths,man=pkg.files(game)
    files={'README.md':(base/'README.md').read_bytes(),'sdk.d.ts':(base/'sdk.d.ts').read_bytes(),'manifest.schema.json':(base/'manifest.schema.json').read_bytes(),'tools/package.py':(base/'tools'/'package.py').read_bytes()}
    for n,p in paths.items():files['examples/four-in-a-row/'+n]=p.read_bytes()
    garden=base/'examples'/'grow-together';(garden/'assets'/'cover.png').write_bytes(make_cover(True))
    for n,p in pkg.files(garden)[0].items():files['examples/grow-together/'+n]=p.read_bytes()
    for p in sorted((base/'profiles').glob('*.json')):files['profiles/'+p.name]=p.read_bytes()
    for p in sorted((base/'simulator').glob('*')): files['simulator/'+p.name]=p.read_bytes()
    for p in sorted((base/'tests').glob('*.test.cjs')): files['tests/'+p.name]=p.read_bytes()
    kit=artifact(files);skill='develop-giovan-mini-game'
    archive={skill+'/SKILL.md':(base/'skill'/skill/'SKILL.md').read_bytes(),skill+'/assets/developer-kit-v1.zip':kit}
    for name,data in {'developer-guide.md':files['README.md'],'developer-kit-v1.zip':kit,skill+'.zip':artifact(archive)}.items():
        (dest/name).write_bytes(data)
        print(name,len(data))
if __name__=='__main__':main()

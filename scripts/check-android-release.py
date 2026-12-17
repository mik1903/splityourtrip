import sys,struct,zipfile
z=zipfile.ZipFile(sys.argv[1])
fail=total=0
for n in z.namelist():
 if not n.endswith('.so') or not any('/'+a+'/' in n for a in ['arm64-v8a','x86_64']):continue
 total+=1
 with z.open(n) as f:b=f.read(8192)
 off=struct.unpack_from('<Q',b,32)[0]
 size,count=struct.unpack_from('<HH',b,54)
 for i in range(off,off+size*count,size):
  t,flags,o,v,_,_,_,align=struct.unpack_from('<IIQQQQQQ',b,i)
  if t==1 and (align<16384 or (o-v)%16384):
   fail+=1
   print(n)
   break
print(f'{fail} incompatible libraries of {total}')
if fail or not total:
 raise SystemExit("Invalid 64-bit library alignment")
from xml.etree import ElementTree as ET
manifest=ET.parse(sys.argv[2])
blocked={'READ_MEDIA_IMAGES','READ_MEDIA_VIDEO','READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE'}
for node in manifest.getroot():
 if node.tag.startswith('uses-permission'):
  name=node.get('{http://schemas.android.com/apk/res/android}name','')
  if name.split('.')[-1] in blocked:
   raise SystemExit("Forbidden permission in merged release manifest: "+name)
print("No broad photo, video or storage permissions")

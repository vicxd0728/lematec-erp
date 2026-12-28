import tarfile,gzip,io,os,stat,subprocess,sys,pathlib,hashlib,zipfile
P=pathlib.Path
# Invoke from the private Linux tool directory, outside the repository and web root.
archive=P(sys.argv[1]).resolve()
with zipfile.ZipFile(archive) as z:
 if z.testzip() or len(z.comment)!=40:raise ValueError("Expected a Git commit archive")
 job=z.read('scripts/linux_release.sh')
 packages=z.read('scripts/linux-alpine-3.23.sha256').decode()
for binary,digest in {'vmlinuz-virt': '8ce908a8cb28d55adcacacf8a16609fa400e07a8826f0084ae5b13b8cb91b9ab', 'qemu/qemu-system-x86_64.exe': 'c685be563d0e139596a8aa9ddb6be7236e205ab104b89a69a7798d1b319d11bc'}.items():
 if hashlib.sha256(P(binary).read_bytes()).hexdigest()!=digest:raise ValueError('Tool mismatch '+binary)

def pack(stream):
 seen=set()
 def item(k,data=b'',mode=0o100755):
  if k in seen:return
  if '/' in k:item(k.rsplit('/',1)[0],mode=0o40755)
  seen.add(k)
  name=k.encode()+b'\0'
  for chunk in (b'070701'+(''.join('%08x'%v for v in (len(seen),mode,0,0,1,0,len(data),0,0,0,0,len(name),0))).encode()+name,data):
   stream.write(chunk+b'\0'*(-len(chunk)%4))
 for k in ['proc','sys','tmp','dev','root','etc','run','work']:item(k,mode=0o40755)
 item('bin/sh',b'busybox',0o120777)
 item('usr/bin/python',b'python3',0o120777)
 for row in packages.splitlines():
  f,h=row.split();assert hashlib.sha256(P(f).read_bytes()).hexdigest()==h
  with tarfile.open(f,ignore_zeros=True) as tar:
   for ent in tar:
    if ent.name.startswith('.') or ent.isdir():continue
    if ent.issym():item(ent.name,ent.linkname.encode(),0o120777)
    elif ent.isfile() or ent.islnk():item(ent.name,tar.extractfile(ent).read(),0o100000|ent.mode)
 item('init',b"""#!/bin/sh
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C.UTF-8 HOME=/root
/bin/busybox mkdir -p /sbin /usr/sbin /usr/bin /bin /usr/share/man
/bin/busybox --install -s
mount -t proc proc /proc
mount -t sysfs sys /sys
mount -t devtmpfs devtmpfs /dev
cd /work
uname -a
node --version && python3 --version && bash /job && echo LINUX_GATE_PASSED || echo LINUX_GATE_FAILED
/bin/busybox poweroff -f
""")
 item('job',job.replace(b'\r',b''))
 if archive:
  z=zipfile.ZipFile(sys.argv[1]);print('archive',z.comment,flush=True)
  for f in z.namelist():
   if '..' in f.split('/') or f.startswith('/') or chr(92) in f:raise ValueError('invalid path')
   if not f.endswith('/'):item('work/'+f,z.read(f))
 item('TRAILER!!!')
with gzip.open('boot.img','wb',compresslevel=1) as stream:pack(stream)
cmd=['qemu/qemu-system-x86_64.exe','-L','qemu/share','-machine','pc,accel=tcg','-cpu','max','-m','1500','-smp','2','-nodefaults','-display','none','-no-reboot','-serial','stdio','-nic','none','-kernel','vmlinuz-virt','-initrd','boot.img','-append','console=ttyS0 loglevel=3 panic=1 random.trust_cpu=on']
r=subprocess.run(cmd,timeout=780,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
P('vm.log').write_bytes(r.stdout)
print(r.stdout.decode('utf8','replace')[-450:])
sys.exit(0 if r.returncode==0 and b'panic' not in r.stdout and b'LINUX_GATE_PASSED' in r.stdout else 1)


"""Exact-case check on the actual upload tree, plus optional byte-for-byte HTTP verification."""
import argparse, concurrent.futures, hashlib, json, posixpath, re, time, urllib.request
from pathlib import Path
from urllib.parse import urlsplit, unquote, urljoin
from html.parser import HTMLParser

def names(files):
    seen = {}
    for name in files:
        if '\\' in name or name.startswith('/') or '..' in name.split('/'):
            raise ValueError('invalid path '+name)
        for i in range(1, len(name.split('/'))+1):
            part = '/'.join(name.split('/')[:i])
            if seen.setdefault(part.casefold(), part) != part:
                raise ValueError('case collision '+part)
    return set(files)

def check_ref(source, value, files, routes):
    if not value or value.startswith(('#','?')): return
    if '\\' in value: raise ValueError('backslash '+value)
    u = urlsplit(value)
    if u.netloc or u.scheme: return
    path = unquote(u.path)
    if not path: return
    if '\\' in path: raise ValueError('encoded backslash '+value)
    target = posixpath.normpath(posixpath.join('/',posixpath.dirname(source),path)).lstrip('/')
    if path.endswith('/') or path in ('.','..'): target = (target+'/' if target else '')+'index.html'
    if target not in files and '/'+target not in routes:
        raise ValueError(f'{source} -> {value} missing or wrong case ({target})')

class Assets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs=[]
    def handle_starttag(self, tag, attrs):
        for k,v in attrs:
            if not v: continue
            if k in ('src','poster') or (k=='href' and tag in ('link','use','a')):
                self.refs.append(v)
            if k=='srcset' and not v.startswith('data:'):
                self.refs.extend(x.strip().split()[0] for x in v.split(',') if x.strip())

def scan(root):
    paths=names([p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()])
    routes={}
    if '_redirects' in paths:
        for line in (root/'_redirects').read_text().splitlines():
            if not line.strip() or line.lstrip().startswith('#'):continue
            src,dst,status=line.split()[:3]
            if '*' not in src:
                if src in routes:raise ValueError('duplicate redirect '+src)
                routes[src]=(dst,int(status))
        for dst,status in routes.values():check_ref('index.html',dst,paths,{})
    total=0
    for key in sorted(paths):
        refs=[]
        if not key.endswith(('.js','.mjs','.html','.css','.webmanifest')):continue
        text=(root/key).read_text(encoding='utf-8-sig')
        if key.endswith('.html'):
            h=Assets()
            h.feed(text)
            refs+=h.refs
            if 'V.LOCAL' in text:raise ValueError('uninjected version '+key)
        if key.endswith(('.css','.html')):
            css=text if key.endswith(".css") else "\n".join(re.findall(r"<style[^>]*>(.*?)</style>",text,re.S|re.I))
            refs+=re.findall(r"""url\(\s*['"]?([^'"\s)]+)""",css,re.I)
            refs+=re.findall(r"""@import\s+['"]([^'"]+)""",css)
        if key.endswith(('.js','.mjs','.html')):
            refs+=re.findall(r"""(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\(\s*|\bserviceWorker\.register\(\s*|\bfetch\(\s*)['"]((?:\.{1,2}/|/)[^'"]+\.(?:m?js|css|svg|png|webp|json|webmanifest)(?:\?[^'"]*)?)['"]""",text)
            if key.endswith('sw.js'):
                for core in re.findall(r'CORE_ASSETS\s*=\s*\[(.*?)\]',text,re.S):
                    refs+=re.findall(r"""['"]([^'"]+)['"]""",core)
        if key.endswith('.webmanifest'):
            m=json.loads(text)
            for entry in [m]+m.get('shortcuts',[]):
                refs.extend(x['src'] for x in entry.get('icons',[]))
                refs.append(entry.get('url') or entry.get('start_url'))
        for v in refs:
            if v and not any(t in v for t in ('$'+'{','{{','var(')):
                check_ref(key,v,paths,routes)
                total+=1
    return paths,routes,total

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a):return None

def live(root,host,paths,routes):
    if urlsplit(host).scheme!='https':raise ValueError('expected https')
    def verify(name):
        route=name if name in routes else '/'+name.removesuffix('index.html')
        url=host.rstrip('/')+route+'?audit='+str(time.time_ns())
        try:
            with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(url,headers={"User-Agent":"LEMATEC-release-check/1.0"}),timeout=25) as r:
                if name in routes or r.status!=200: raise ValueError('unexpected status')
                if r.read()!=(root/name).read_bytes():raise ValueError('body differs')
                types={'.html':['text/html'],'.css':['text/css'],'.png':['image/png'],'.js':['application/javascript','text/javascript'],'.webmanifest':['application/manifest+json','application/json'],'.svg':['image/svg+xml'],'.json':['application/json'],'.webp':['image/webp']}
                allowed=types.get(Path(name).suffix)
                if allowed and r.headers.get_content_type() not in allowed:raise ValueError('wrong mime '+r.headers.get_content_type())
        except urllib.error.HTTPError as e:
            if name not in routes:raise
            target,status=routes[name]
            if e.code!=status or urljoin(url,e.headers.get('Location','').split('?')[0])!=urljoin(url,target):
                raise ValueError('incorrect redirect '+route)
    def retry(k):
        for attempt in range(3):
            try:verify(k);return
            except Exception as exc:
                if attempt==2:return k+' '+str(exc)
                time.sleep(1)
    items=sorted(paths-{'_headers','_redirects'})+list(routes)
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        errors=[e for e in pool.map(retry,items) if e]
    if errors:raise ValueError(errors)
    print('HTTP bytes, MIME and redirects PASS',len(items))

def source(root):
    files=names([p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file() and not set(p.relative_to(root).parts)&{'.git','node_modules','.wrangler','_publish','__pycache__'}])
    for name in sorted(files):
        if not name.endswith(('.js','.cjs','.mjs')):continue
        for url in re.findall(r"""^\s*(?:export|import)\b[^\n;]*?\bfrom\s*['"](\.[^'"]+)['"]""",(root/name).read_text(encoding='utf-8-sig'),re.M):
            check_ref(name,url,files,{})
    print('Source path check',len(files))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('--source',type=Path)
    p.add_argument('--live')
    p.add_argument('--manifest',type=Path)
    a=p.parse_args()
    if a.source:source(a.source)
    files,routes,refs=scan(a.root)
    if (a.root/'erp/index.html').is_file():
        for legacy,target in {'/lematec-erp/':'/','/lematec-erp/manifest.webmanifest':'/manifest.webmanifest','/lematec-erp/icons/apple-touch-icon-v2.png':'/icons/apple-touch-icon-v2.png','/lematec-erp/sw.js':'/sw.js'}.items():
            if routes.get(legacy)!=(target,302):raise ValueError('Missing migration '+legacy)
        if 'lematec-erp/index.html' in files:raise ValueError('Obsolete ERP copy')
    print('Files',len(files),'refs',refs,'redirects',len(routes))
    if a.manifest:a.manifest.write_text(json.dumps({n:hashlib.sha256((a.root/n).read_bytes()).hexdigest() for n in sorted(files)},indent=2))
    if a.live:live(a.root,a.live,files,routes)

import argparse,re,time,urllib.request
from pathlib import Path

def validate(version,prev=None):
    if not re.fullmatch('[1-9][0-9]*',version): raise ValueError('expected integer ERP_VERSION')
    if prev is not None and int(version)!=int(prev.split('.')[0])+1:
        raise ValueError('version reused or gap, verify production before release')
    return version

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--live',action='store_true')
    a=p.parse_args()
    previous=None
    if a.live:
        with urllib.request.urlopen(urllib.request.Request('https://lematec-erp.pages.dev/?versionCheck='+str(time.time_ns()),headers={"User-Agent":"LEMATEC-release-check/1.0"}),timeout=20) as res:
            previous,=re.findall(r'data-erp-version>V\.([0-9]+(?:\.[0-9]+)*)</span>',res.read().decode())
    print(validate(Path('ERP_VERSION').read_text().strip(),previous))

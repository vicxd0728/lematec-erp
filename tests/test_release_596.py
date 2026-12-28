import unittest
from datetime import datetime,timezone,timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from scripts import release_paths as paths, schedule_watch as watch, release_version as version

class Release(unittest.TestCase):
    def test_case(self):
        for files in [['A.js','a.js'],['Img/a','img/b']]:
            with self.assertRaises(ValueError):paths.names(files)
    def test_broken_reference(self):
        for k in ['a.JS','..\\a.js','./missing','%5Ca.js']:
            with self.assertRaises(ValueError):paths.check_ref('index.html',k,{'a.js'}, {})
    def test_legacy(self):
        with TemporaryDirectory() as d:
            p=Path(d)/'lematec-erp';p.mkdir()
            (p/'index.html').write_text('<link rel="manifest" href="./manifest.webmanifest">')
            with self.assertRaises(ValueError):paths.scan(Path(d))
    def test_placeholder(self):
        with TemporaryDirectory() as d:
            (Path(d)/'index.html').write_text('V.LOCAL')
            with self.assertRaises(ValueError):paths.scan(Path(d))
    def test_version(self):
        self.assertEqual(version.validate('596','595.2'),'596')
        for k in ['595','596.1','597']:
            with self.assertRaises(ValueError):version.validate(k,'595.2')
    def test_status(self):
        now=datetime(2026,12,28,3,58,tzinfo=timezone.utc)
        for age,code,expected in [(1,'success','成功'),(1,'failure','執行異常'),(15,'success','等待回執'),(50,'success','逾時未完成'),(30,'in_progress','逾時未完成')]:
            r=watch.assess('*/10 0-9 * * *',20,[(now-timedelta(minutes=age),code,'42')],now)
            self.assertEqual(r['state'],expected)
        self.assertEqual(watch.assess('7,37 * * * *',30,[],now)['state'],'缺少紀錄')
    def test_overnight(self):
        now=datetime(2026,12,28,20,0,tzinfo=timezone.utc)
        self.assertEqual(watch.slot('*/10 0-9 * * *',now).hour,9)
        self.assertEqual(watch.slot('17 2 * * 1,4',now).day,28)
    def test_coverage(self):
        workflows=Path('.github/workflows')
        self.assertEqual({p.name for p in workflows.glob('*.yml') if 'cron:' in p.read_text(encoding='utf8')},{v[0] for v in watch.GH.values()})
        for f,expr,_ in watch.GH.values():
            self.assertIn('"'+expr+'"',(workflows/f).read_text(encoding='utf8'))
        for expr,_ in watch.CF.values():
            self.assertIn('"'+expr+'"',Path('wrangler.green-wave.jsonc').read_text(encoding='utf8'))

from datetime import datetime,timedelta,timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from scripts import schedule_watch as watch, check_main_alignment as guard

class Release(TestCase):
    def test_rules(self):
        guard.local_rules(Path('.'))
        with TemporaryDirectory() as root:
            wf=Path(root)/'.github/workflows'
            wf.mkdir(parents=True)
            for name in guard.WORKFLOWS:
                (wf/name).write_bytes((Path('.github/workflows')/name).read_bytes())
            for bad in ['\n  push:\n', '\n      - run: wrangler deploy\n','\n      - run: python migrate.py --apply\n']:
                file=wf/guard.WORKFLOWS[0]
                source=(Path('.github/workflows')/file.name).read_text(encoding='utf8')
                file.write_text(source.replace('workflow_dispatch:', 'workflow_dispatch:'+bad), encoding='utf8')
                with self.assertRaises(ValueError):guard.local_rules(Path(root))

    def test_saved_and_main(self):
        b='release/erp-v597'
        old='a'*40
        sha='b'*40
        for phase,target in [('before',old),('aligned',sha)]:
            guard.check_refs(sha,{b:sha,'main':target},b,{'main':old},phase)
            for wrong in [{b:sha,'main':'c'*40},{b:old,'main':target},{}]:
                with self.assertRaises(ValueError):guard.check_refs(sha,wrong,b,{'main':old},phase)

class Schedule(TestCase):
    start=datetime(2026,12,29,0,17,tzinfo=timezone.utc)
    expr='17 */6 * * *'
    def check(self,runs,hours=13):
        return watch.window(self.expr,270,runs,self.start+timedelta(hours=hours),self.start)
    def test_success_does_not_erase_gap(self):
        runs=[(self.start,'success','r1'),(self.start+timedelta(hours=12),'success','r3')]
        h=self.check(runs+[runs[0]])
        self.assertEqual([h[k] for k in ('expected','observed','success','missing','longest')],[3,2,2,1,720])
        self.assertEqual(h['problems'][0]['time'],'12/29 14:17')
        r=watch.inspect_runs('異動鏡像',self.expr,270,runs,self.start+timedelta(hours=13))
        self.assertEqual((r['state'],r['review']),('成功',True))
    def test_late_and_failed(self):
        t=self.start+timedelta(hours=5)
        h=self.check([(t,'failure','1'),(t,'success','2')],5)
        self.assertEqual((h['late'],h['extra'],h['failed'],h['success']),(1,1,1,1))
    def test_grace(self):
        self.assertEqual(self.check([],4)['pending'],1)
        self.assertEqual(self.check([],4.5)['missing'],1)
        self.assertEqual(self.check([(self.start,'queued','p')],5)['failed'],1)
    def test_overnight(self):
        h=watch.window('*/10 0-9 * * *',20,[],self.start,self.start-timedelta(hours=15))
        self.assertEqual(h['expected'],6)
    def test_only_scheduled(self):
        wf='test.yml'
        row=dict(created_at=self.start.isoformat(),conclusion='success',event='schedule',
                 head_branch='main',id=1,path='.github/workflows/'+wf)
        rows=[row,dict(row,event='workflow_dispatch'),dict(row,head_branch='qa'),dict(row,path='other')]
        with patch.object(watch,'cli',side_effect=[{'state':'active'},{'workflow_runs':rows}]):
            self.assertEqual(watch.github('gh',wf),[(self.start,'success','1')])
    def test_unknown_is_not_missing(self):
        with patch.object(watch,'cloud',side_effect=TimeoutError('secret')),patch.object(watch,'github',return_value=[]):
            data=watch.run('fake','fake')
        self.assertEqual(data['jobs']['現場抽檢']['state'],'未確認')
        self.assertEqual(data['jobs']['ERP 每日健康檢查']['state'],'缺少紀錄')
        with TemporaryDirectory() as root:
            data['jobs']['<script>']={'state':'未確認'}
            watch.save(Path(root),data)
            page=(Path(root)/'index.html').read_text(encoding='utf8')
            self.assertIn('&lt;script&gt;',page)
            self.assertNotIn('secret',(Path(root)/'latest.json').read_text(encoding='utf8'))

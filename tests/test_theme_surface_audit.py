import importlib.util,re,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def module(name,relative):
    spec=importlib.util.spec_from_file_location(name,ROOT/relative)
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
audit=module('surface_audit','scripts/audit_theme_surfaces.py')
palette=module('surface_palette','scripts/generate_erp_themes.py')

def contrast(a,b):
    def luminance(color):
        rgb=[int(color[n:n+2],16)/255 for n in (1,3,5)]
        return sum((v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4)*w for v,w in zip(rgb,[.2126,.7152,.0722]))
    low,high=sorted([luminance(a),luminance(b)]);return (high+.05)/(low+.05)

class ThemeSurfaceAuditTest(unittest.TestCase):
    def test_all_application_css_and_inline_templates_use_paired_theme_surfaces(self):
        self.assertEqual(audit.audit((ROOT/'index.html').read_text(encoding='utf8')),[])
    def test_unknown_future_component_cannot_bypass_audit(self):
        for background in ['rgba(8,20,14,.92)','#132b30','linear-gradient(#123,#05101a)']:
            source='<style>.future-component{background:'+background+';color:var(--text)}</style>'
            self.assertTrue(audit.audit(source))
        self.assertTrue(audit.audit('<style>.future-component{background:var(--bg2);color:#07283a}</style>'))
    def test_reading_surface_in_inline_modal_is_checked_but_media_scrim_is_retained(self):
        self.assertTrue(audit.audit('<style></style><div style="background:rgba(8,20,14,.92);color:var(--text)">Title</div>'))
        self.assertEqual(audit.audit('<style>.modal-bg{background:rgba(0,0,0,.75)}.video-play{background:rgba(0,0,0,.42);color:#fff}</style>'),[])
    def test_ops_source_pairs_canvas_with_heading_chip_and_card_tokens_for_every_theme(self):
        source=(ROOT/'index.html').read_text(encoding='utf8')
        def prop(selector,name):
            rule=re.search(re.escape(selector)+r'\{([^{}]*)\}',source)
            return re.search(r'(?:^|;)\s*'+name+r'\s*:\s*([^;]+)',rule[1])[1].strip()
        self.assertEqual(prop('.ops-hero','background'),'var(--bg2)')
        self.assertEqual(prop('.ops-card','background'),'var(--bg2)')
        self.assertEqual(prop('.ops-chip','background'),'var(--bg3)')
        self.assertEqual(prop('.ops-title','color'),'var(--text)')
        self.assertEqual(prop('.ops-sub','color'),'var(--text3)')
        for key,canvas,surface,inset,accent,action,muted,kind in palette.THEMES:
            with self.subTest(theme=key):
                primary='#252a2d' if key=='industrial' else '#19283b' if key in ['light','warm','ink'] else '#f0f5fa'
                for fg in [primary,muted,accent]:self.assertGreaterEqual(contrast(fg,surface),4.5)
                self.assertGreaterEqual(contrast(muted,inset),4.5)

    def test_status_pairs_across_every_generated_palette(self):
        # This suite also runs without Chrome. Check the production CSS recipe
        # against emitted theme tokens, including the neutral fallback.
        source=(ROOT/'index.html').read_text(encoding='utf8')
        self.assertNotRegex(source,r'class="(?:pill|corder-status)"[^>]*style="[^"]*(?:background|color)\s*:')
        self.assertIn("'缺料待補':'danger'",source)
        self.assertIn("'待入庫':'pending'",source)
        self.assertIn("?PILL[t]:'neutral'",source)
        self.assertIn('color:color-mix(in srgb,var(--pill-ink) 78%,var(--text))',source)
        self.assertIn('background-color:color-mix(in srgb,var(--pill-ink) 8%,var(--bg2))',source)
        tokens=set(re.findall(r'--pill-ink:var\(--([\w-]+)\)',source))
        self.assertTrue({'red2','amber','text2','green2','blue2','purple'}<=tokens)
        pairs=re.findall(r'([^{}]+)\{color-scheme:(?:light|dark);(--bg:[^}]+)\}',(ROOT/'erp-themes.css').read_text(encoding='utf8'))
        self.assertEqual(len(pairs),len(palette.THEMES))
        def mix(a,b,pct):
            return '#'+''.join('%02x'%round((int(a[i:i+2],16)*pct+int(b[i:i+2],16)*(100-pct))/100) for i in (1,3,5))
        for selector,body in pairs:
            colors=dict(re.findall(r'--([\w-]+):(#[a-fA-F0-9]{6});',body))
            for key in tokens:
                with self.subTest(theme=selector.strip()[-60:],token=key):
                    fg=mix(colors[key],colors['text'],78)
                    bg=mix(colors[key],colors['bg2'],8)
                    self.assertGreaterEqual(contrast(fg,bg),4.5)

if __name__=='__main__':unittest.main()

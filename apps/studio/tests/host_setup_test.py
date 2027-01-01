import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import host_setup as h
import wiki_first as wiki

class HostSetup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.data = self.home / '.local/share/acx-studio'
        for mock in [patch.object(h,'HOME',self.home),patch.object(h,'DATA',self.data),
                     patch('shutil.which',return_value='cli')]:
            mock.start()
            self.addCleanup(mock.stop)

    def cli(self,*args):
        with patch.object(sys,'argv',['host_setup',*args]):
            h.main()

    def test_preview_mixed_installations(self):
        import contextlib, io
        cache = self.home/'.codex/plugins/cache/acx-studio/sdlc/3.0.0/skills/studio/studio.mjs'
        h.write(cache,b'previous')
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.cli('--host','codex')
        self.assertIn('available launchers 3.0.0',output.getvalue())
        self.assertEqual(cache.read_bytes(),b'previous')
        self.assertFalse((self.home/'.claude').exists())

    def test_standalone_upgrade(self):
        root = self.home/'.codex'
        old = self.data/'1.0.0'
        h.write(old/'.studio-install',b'1.0.0')
        for name in ('studio.mjs','SKILL.md'):
            h.write(old/'plugins/sdlc/skills/studio'/name,b'old')
            h.write(root/'skills/studio'/name,b'old')
            h.write(self.data/h.VERSION/'plugins/sdlc/skills/studio'/name,b'new')
        args = ['--apply','--standalone','--host','codex']
        self.cli(*args)
        launcher = root/'skills/studio/studio.mjs'
        self.assertEqual(launcher.read_bytes(),b'new')
        launcher.write_bytes(b'manual')
        self.assertRaises(ValueError,self.cli,*args)
        self.assertEqual(launcher.read_bytes(), b'manual')

    def test_guide_upgrade(self):
        guide = self.home/'.codex/AGENTS.md'
        prefix = '~/.codex/plugins/cache/acx-studio/sdlc/'
        note = 'sdlc:studio 우선 ' + prefix + '0.9.0/skills/studio/SKILL.md'
        h.write(guide, note.encode())
        self.cli('--apply')
        self.assertEqual(guide.read_text('utf8'), note)
        h.write(self.home/prefix[2:]/h.VERSION/'skills/studio/studio.mjs', b'// installed')
        self.cli('--apply')
        self.assertEqual(guide.read_text('utf8'), note.replace('0.9.0', h.VERSION))

    def test_repair(self):
        config = self.home/'.codex/config.toml'
        old = b'[skills]\nmax_context_tokens=20 # keep\n[computer_use.windows.always_allowed_app_ids]\n"obsidian.exe" = true\n'
        h.write(config,old)
        root=self.home/'.codex/plugins/cache/openai-primary-runtime/spreadsheets/test/skills'
        h.write(root/'spreadsheets/assets/file-spreadsheet.png',b'\x89PNGtest')
        yaml=root/'excel-live-control/agents/openai.yaml'
        h.write(yaml,b'icon_small: "../spreadsheets/assets/file-spreadsheet.png"')
        self.cli()
        self.assertEqual(config.read_bytes(),old)
        args=['--apply','--shell','powershell','--icons']
        self.cli(*args)
        self.assertIn('10000 # keep',config.read_text())
        self.assertIn('shell_snapshot = false',config.read_text())
        self.assertIn('./assets/',yaml.read_text())
        self.cli(*args)
        backup, = (self.data/'backups').iterdir()
        self.cli('--restore',backup.name)
        self.assertEqual(config.read_bytes(),old)
        self.assertFalse((self.home/'.claude/CLAUDE.md').exists())

    def test_wiki(self):
        hook = self.data/h.VERSION/'apps/studio/wiki_first.py'
        h.write(hook,Path(wiki.__file__).read_bytes())
        server = self.home/'server.py'
        h.write(server,b'')
        with patch('subprocess.run'):
            for _ in range(2):
                self.cli('--apply','--wiki',str(server))
        for f in ['.codex/hooks.json','.claude/settings.json']:
            groups=json.loads((self.home/f).read_bytes())['hooks']['UserPromptSubmit']
            self.assertEqual(len(groups),1)
        self.assertIsNone(wiki.topic('ACX Studio 위키 제외',''))
        self.assertEqual(wiki.topic('ACX Studio 기록',''),'ACX Studio')

    def test_refresh_ranker(self):
        target=self.data/h.VERSION/'apps/studio/wiki_first.py'
        target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes((h.HERE/'wiki_first.py').read_bytes())
        sample=b"  runtime=Path.home()/'.local/share/acx-studio/1.0.0/apps/studio/wiki_first.py'\r\n  runpy.run_path(str(runtime))['ranked_paths']"
        self.assertEqual(h.refresh_ranker(sample),sample.replace(b'1.0.0',h.VERSION.encode()))
        for data in [sample+sample,sample.splitlines()[0],sample.replace(b'1.0.0',b'999.0.0')]:
            self.assertEqual(h.refresh_ranker(data),data)

    def test_safety(self):
        self.cli('--apply','--host','codex','--shell','other')
        backup, = (self.data/'backups').iterdir()
        config=self.home/'.codex/config.toml'
        self.assertNotIn('shell_snapshot',config.read_text())
        config.write_bytes(b'# manual edit')
        with self.assertRaises(RuntimeError):
            h.restore(backup.name)
        self.assertRaises(ValueError,h.restore,'..')
        with patch('subprocess.call',return_value=0) as call, patch.dict(os.environ,{'CODEX_WINDOWS_REGISTERED_CORE':'1'}):
            self.cli('--codex','--version')
            self.assertNotIn('CODEX_WINDOWS_REGISTERED_CORE',call.call_args.kwargs['env'])
            self.assertIn('CODEX_WINDOWS_REGISTERED_CORE',os.environ)

if __name__=='__main__':
    unittest.main()

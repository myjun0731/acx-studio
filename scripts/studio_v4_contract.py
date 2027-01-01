"""Inventory the immutable v4 contract from git, ignoring local caches."""
import json, subprocess, sys, re
from pathlib import Path
base = '1cc6952e7a78bfaa82c688b3c0408aa900518770'
def inventory(ref):
    paths = subprocess.check_output(['git','ls-tree','-r','--name-only',ref],encoding='utf8').splitlines()
    return sorted(p for p in paths if re.search(r'^(plugins|codex)/[^/]+/(skills/[^/]+/SKILL.md|\.(claude|codex)-plugin/plugin.json|(?:hooks|commands|agents|workflows)/.+)$',p)
                  or p.startswith(('apps/studio/tests/', 'tests/runner/')))
old=set(inventory(base))
missing=old-set(inventory('HEAD'))
assert not missing,sorted(missing)
for host,manifest in [('claude','.claude-plugin/marketplace.json'),('codex','.agents/plugins/marketplace.json')]:
    def entries(ref):
        items=json.loads(subprocess.check_output(['git','show',ref+':'+manifest]))['plugins']
        return {p['name']:(p['source'] if isinstance(p['source'],str) else p['source']['path']).removeprefix('./') for p in items}
    original=entries(base)
    assert original.items() <= entries('HEAD').items()
    print(host,len(original),sum(p.startswith(root+'/skills/') and p.endswith('/SKILL.md') for root in original.values() for p in old))
print(len(old),'v4 paths retained')
for path in ['apps/studio/src/web/Console.tsx','apps/studio/tests/control.test.mjs','apps/studio/tests/p12.test.mjs']:
    assert 'bind' in Path(path).read_text(encoding='utf8')
cases=json.loads(Path('apps/studio/tests/intent-cases.json').read_text(encoding='utf8'))
assert set(cases)=={'act','ask','deny'} and all(len(set(group))==10 for group in cases.values())

"""Inventory the supported Studio 3 surface. Run from the repository root."""
import csv, re, sys, json
from pathlib import Path
from io import StringIO

def read(p):
    return Path(p).read_text(encoding='utf8')

rows = set()
def add(group, kind, value, test, host='both'):
    rows.add((group, kind, value, host, test))

market = json.loads(read('.agents/plugins/marketplace.json'))
codex = {p['name']:p['source']['path'] for p in market['plugins']}
for p in Path('plugins').glob('*/.claude-plugin/plugin.json'):
    name = p.parents[1].name
    host = 'both' if name in codex else 'claude'
    add('F14','plugin',name,'hosts/gen_codex',host)
    for s in p.parents[1].glob('skills/*/SKILL.md'):
        both = name in codex and (Path(codex[name])/'skills'/s.parent.name/'SKILL.md').exists()
        add('F14','skill',name+':'+s.parent.name,'hosts/gen_codex','both' if both else 'claude')
for p in Path('plugins').glob('*/*/**/*'):
    if p.is_file() and p.parts[2] in ('commands','agents','hooks','workflows') and '__pycache__' not in p.parts:
        add('F14','asset',p.as_posix(),'check_refs/test_hooks','claude')
src = Path('apps/studio/src')
for line in read('plugins/sdlc/runner/acx.cjs').split('const USAGE = ')[1].split(chr(96))[1].splitlines():
    if line.strip():
        add('F04','usage',line.strip(),'runner')
    for flag in re.findall(r'--[\w-]+',line):
        add('F04','option',flag,'runner')
for p in src.rglob('*.tsx'):
    for key in re.findall(r"\be\.key\s*[!=]==?\s*['\"]([^'\"]+)['\"]",read(p)):
        add('F02','key',key,'browser/dashboard')
    for key in re.findall(r"\.key\.toLowerCase\(\)\s*===\s*'(\w)'",read(p)):
        add('F02','key','Ctrl/Meta+'+key,'browser/dashboard')
for menu in re.findall(r"^const destinations=.*|^export const tools=.*|^const widgets=.*",read(src/'web/Dashboard.tsx'),re.M):
    for name in re.findall("'([^']+)'",menu):
        add('F02','menu',name,'dashboard')
server = read(src/'server.ts')
for route in 'session v1/team v1/capabilities v1/dev-tools v1/editor v1/runs v1/control/:slug v1/evidence/:slug v1/diagnostics v1/health v1/events v1/workspace v1/runs/:slug/artifacts/:kind v1/runs/:slug/inspect'.split():
    if ':slug' in route:
        match = (r'/v1/(control|evidence)/' if route.startswith(('v1/control','v1/evidence'))
                 else r'/v1/runs/([^/]+)/(?:artifacts/([a-z]+)|inspect)')
        if match not in server.replace(r'\/','/'):
            continue
    elif "'/"+route+"'" not in server:
        continue
    add('F03','route','/'+route,'server/browser-control')
for action in 'pause resume checkpoint approve verify recovery step continue bind reconcile'.split():
    if "'"+action+"'" not in read(src/'control.ts'):
        continue
    add('F05','action',action,'control')
for role in 'owner operator reviewer viewer'.split():
    if "'"+role+"'" not in read(src/'team.ts'):
        continue
    add('F11','role',role,'team/remote')
if 'event: snapshot' in server: add('F03','SSE','snapshot','observer/reconnect')
for line in read('docs/studio-4-compat.md').splitlines():
    if line.startswith('| F'):
        group, behavior, tests = (x.strip() for x in line.split('|')[1:4])
        add(group,'scenario',behavior,tests)
out = StringIO()
writer = csv.writer(out,lineterminator='\n')
writer.writerow(['id','kind','input','host','evidence'])
writer.writerows(sorted(rows))
path = Path('docs/studio-3.csv')
if '--record' in sys.argv:
    path.write_text(out.getvalue(),encoding='utf8')
else:
    missing = set(map(tuple,list(csv.reader(StringIO(read(path))))[1:])) - rows
    if missing:
        sys.exit('Missing baseline entries: '+str(sorted(missing)))
print(len(rows),'inventory rows')

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from wiki_first import preflight


class Retry(unittest.IsolatedAsyncioTestCase):
    async def test_partial_retry(self):
        paths = ['concepts/wiki.md', 'sources/wiki.md']
        calls = []
        async def call(name, args):
            calls.append(args.get('filepath', name))
            if name == 'simple_search':
                return [{'filename': p} for p in paths + paths]
            if len(calls) == 3:
                raise TimeoutError
            return 'private body'
        cache = {}
        with self.assertRaises(TimeoutError):
            await preflight(call, 'wiki', '', cache)
        self.assertEqual(await preflight(call, 'wiki', '', cache), paths)
        self.assertEqual(calls, ['simple_search', *paths, paths[1]])
        self.assertNotIn('private body', repr(cache))
        await preflight(call, 'wiki', '', {})
        self.assertEqual(calls.count('simple_search'), 2)

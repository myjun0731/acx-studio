"""ranked_paths privacy filtering and relevance (2.1.0). Offline: no MCP server, no vault, no writes."""
from pathlib import Path
import sys
import unicodedata
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import wiki_first as wiki

KEY = 'ACX Studio'


def hits(*names):
    return [{'filename': n} for n in names]


class Privacy(unittest.TestCase):
    def test_private_titles_dropped(self):
        # Each title also matches the key, so only the privacy filter can drop it.
        for title in ['ＡＰＩ ｋｅｙ', 'pass\u200bword', '\u202e설치 기록', '연락처\u2028목록',
                      'ssh-key 백업', 'access_token 갱신', 'refresh token', 'Bearer 설정', 'passphrase',
                      '개인키 보관', '비밀 키', '주민번호', '전화번호 목록', '계좌번호', '카드번호', '인증서 갱신',
                      'someone@example.com 메모', '010-1234-5678 연락', '900101-1234567',
                      '1234-5678-9012-3456', 'ghp_' + 'a' * 24, 'sk-' + 'abc123' * 4,
                      'AKIA' + 'ABCDEFGHIJ234567', 'eyJhbGciOiJIUzI1NiJ9.payload',
                      '1936d9a426fe2a3089b6f075a6d97a6cb5faea1a']:
            with self.subTest(title=title):
                self.assertEqual(wiki.ranked_paths(hits(f'concepts/{KEY} {title}.md'), KEY, '출시'), [])

    def test_ordinary_titles_kept(self):
        for title in ['인증서버 설정', '토큰 예산', 'long-release-notes-for-version-2026-and-beyond',
                      '2.0.0 개발·출시 검증 기록', '설치 2026-12-20']:
            path = f'sources/{KEY} {title}.md'
            with self.subTest(title=title):
                self.assertEqual(wiki.ranked_paths(hits(path), KEY, ''), [path])
        self.assertEqual(wiki.ranked_paths(hits('concepts/개인 위키.md'), 'wiki', ''), ['concepts/개인 위키.md'])

    def test_filtered_titles_never_returned_among_many(self):
        bad = f'concepts/{KEY} password.md'
        good = [f'concepts/{KEY} 기록 {i}.md' for i in range(5)]
        out = wiki.ranked_paths(hits(bad, *good), KEY, '기록')
        self.assertNotIn(bad, out)
        self.assertEqual(out, good[:3])

    def test_malformed_input(self):
        for bad in [None, {}, {'filename': 'concepts/ACX Studio.md'}, 'concepts/ACX Studio.md']:
            self.assertEqual(wiki.ranked_paths(bad, KEY, ''), [])
        mixed = [None, 3, {'filename': None}, {'filename': 7}, {'path': 'concepts/ACX Studio.md'},
                 {'filename': 'concepts/ACX Studio.md'}]
        self.assertEqual(wiki.ranked_paths(mixed, KEY, None), ['concepts/ACX Studio.md'])
        self.assertEqual(wiki.ranked_paths(hits('concepts/ACX Studio.md'), None, ''), [])


class Relevance(unittest.TestCase):
    def test_key_is_a_whole_word(self):
        found = wiki.ranked_paths(hits('concepts/contact 정리.md', 'concepts/impact 분석.md',
                                       'concepts/act 저장소 결정.md', 'concepts/act의 구조.md'), 'act', '')
        self.assertEqual(found, ['concepts/act 저장소 결정.md', 'concepts/act의 구조.md'])

    def test_cwd_style_key_matches_spaced_title(self):
        paths = ['concepts/ACX Studio 설치.md', 'sources/acx_studio 결정.md', 'qa/ACXStudio 질문.md']
        self.assertEqual(wiki.ranked_paths(hits(*paths), 'acx-studio', ''), paths)

    def test_latin_words_do_not_match_inside_words(self):
        # 'os' and 'ui' used to match inside 'kiosk guide' and reach the score threshold.
        self.assertEqual(wiki.ranked_paths(hits('concepts/kiosk guide.md'), KEY, 'os ui'), [])
        self.assertEqual(wiki.ranked_paths(hits('concepts/os ui 비교.md'), KEY, 'os ui'), ['concepts/os ui 비교.md'])

    def test_stopwords_do_not_qualify(self):
        self.assertEqual(wiki.ranked_paths(hits('concepts/the and of.md'), KEY, 'the and of'), [])

    def test_korean_particles_stripped(self):
        memo, retro = f'concepts/{KEY} 메모.md', f'concepts/{KEY} 회고.md'
        self.assertEqual(wiki.ranked_paths(hits(memo, retro), KEY, '지난 회고를 보여줘'), [retro, memo])
        # A one-syllable remainder is not stripped ('결과' stays '결과').
        self.assertEqual(wiki.ranked_paths(hits(f'concepts/{KEY} 결.md', f'concepts/{KEY} 결과.md'), KEY, '결과')[0],
                         f'concepts/{KEY} 결과.md')

    def test_requested_version_first(self):
        old = f'sources/{KEY} 1.0.0 개발·출시 검증 기록.md'
        new = f'sources/{KEY} 2.0.0 개발·출시 검증 기록.md'
        self.assertEqual(wiki.ranked_paths(hits(old, new), KEY, 'ACX Studio 2.0.0 기록'), [new, old])
        self.assertEqual(wiki.ranked_paths(hits(new, old), KEY, 'ACX Studio 1.0.0 기록'), [old, new])

    def test_version_alone_does_not_qualify(self):
        self.assertEqual(wiki.ranked_paths(hits('concepts/Other 2.0.0.md'), KEY, '2.0.0 알려줘'), [])
        # Version digits do not leak into word terms ('10' from 1.10.0).
        self.assertEqual(wiki.ranked_paths(hits('concepts/10 20 메모.md'), KEY, '1.10.0 2.20.0'), [])

    def test_recent_prefers_highest_version_numerically(self):
        paths = [f'sources/{KEY} {v} 검증 기록.md' for v in ['1.0.0', '2.0.0', '1.10.0', '1.9.0']]
        self.assertEqual(wiki.ranked_paths(hits(*paths), KEY, '최신 기록'), [paths[1], paths[2], paths[3]])
        # Without a recency word the search order is kept.
        self.assertEqual(wiki.ranked_paths(hits(*paths), KEY, '기록'), paths[:3])

    def test_unicode_and_case_duplicates_count_once(self):
        nfc = f'concepts/{KEY} 설치.md'
        nfd = unicodedata.normalize('NFD', nfc)
        upper = f'concepts/{KEY.upper()} 설치.md'
        other = f'concepts/{KEY} 배포.md'
        self.assertEqual(wiki.ranked_paths(hits(nfc, nfd, upper, other), KEY, ''), [nfc, other])

    def test_existing_exact_and_release_behaviour(self):
        target = f'sources/{KEY} 2.0.0 정식 출시.md'
        filler = [f'concepts/{KEY} example {i}.md' for i in range(50)]
        self.assertEqual(wiki.ranked_paths(hits(*filler, target, target), KEY, 'ACX Studio 최신 정식 출시'), [target])
        exact = f'concepts/{KEY}.md'
        self.assertEqual(wiki.ranked_paths(hits(*filler, exact, target), KEY, '최신 정식 출시'), [target, exact])

    def test_output_is_subset_and_capped(self):
        paths = [f'concepts/{KEY} 노트 {i}.md' for i in range(20)]
        out = wiki.ranked_paths(hits(*paths), KEY, '노트')
        self.assertEqual(len(out), 3)
        self.assertTrue(set(out) <= set(paths))


if __name__ == '__main__':
    unittest.main()

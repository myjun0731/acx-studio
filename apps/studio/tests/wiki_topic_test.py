from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import wiki_first as wiki

class WikiTopic(unittest.TestCase):
    def test_context(self):
        for q in ['지난번 양쪽 호스트에서 재설치한 로컬 IDE의 최신 정식 출시 버전',
                  '지난번 양쪽 호스트 마켓을 분리한 이유','우리 로컬 IDE의 최신 정식 출시 커밋',
                  '내가 설정한 로컬 IDE의 설치 결과','지난번 양쪽 호스트의 재설치 결과',
                  '이번에 로컬 IDE 소스 편집 모드로 열려면?']:
            self.assertEqual(wiki.topic(q,'elsewhere'),'ACX Studio')
        for q in ['영어 문장 We act together에서 act의 품사를 알려줘','내가 준 숫자 37+46 계산',
                  '영어 문장 We act now 번역','양쪽 호스트 재설치 위키 제외','안녕','37+46']:
            self.assertIsNone(wiki.topic(q,'act'))
        self.assertIsNone(wiki.topic('프로젝트 설치','/work/api_key'))

    def test_sensitive_and_unrelated(self):
        for title in ['API 키','개인 정보','credentials','접근 토큰','password','비밀번호']:
            self.assertFalse(wiki.ranked_paths([{'filename':f'concepts/ACX Studio {title}.md'}],'ACX Studio','출시'))
        for bad in ['sources/무관.md','qa/../ACX Studio.md','raw/ACX Studio.md','sources/.ACX Studio.md']:
            self.assertFalse(wiki.ranked_paths([{'filename':bad}],'ACX Studio','출시'))

    def test_large(self):
        hits = [{'filename':f'concepts/ACX Studio example {i}.md'} for i in range(10000)]
        target = 'sources/ACX Studio 2.0.0 정식 출시.md'
        hits.extend([{'filename':target}]*2)
        self.assertEqual(wiki.ranked_paths(hits,'ACX Studio','ACX Studio 최신 정식 출시'),[target])
        self.assertEqual(len(wiki.ranked_paths(hits,'ACX Studio','')),3)

    def test_changed_index(self):
        for path in ['concepts/개인 위키.md','concepts/위키 변경.md','sources/위키 변경.md']:
            self.assertEqual(wiki.ranked_paths([{'filename':path}],'wiki',''),[path])
        self.assertEqual(wiki.ranked_paths([],'wiki',''),[])

    def test_korean_particles(self):
        for prompt in ['ACX Studio의 설치 기록','ACX Studio를 배포','ACX Studio는 어떻게','acx-studio에서 확인',
                       'ACX_Studio로 진행','acxstudio 결정 이유']:
            self.assertEqual(wiki.topic(prompt,''),'ACX Studio',prompt)
        self.assertEqual(wiki.topic('옵시디언에 정리한 내용',''),'Obsidian')
        self.assertEqual(wiki.topic('위키에서 찾아줘',''),'wiki')
        self.assertIsNone(wiki.topic('myacx studiox 메모',''))

    def test_skip_intent(self):
        for prompt in ['ACX Studio 위키 조회는 건너뛰어','ACX Studio 위키 제외','위키는 빼고 ACX Studio 설명',
                       '위키 없이 ACX Studio','옵시디언 검색하지 마','외부 조회 금지하고 ACX Studio',
                       '위키 확인은 생략하고 ACX Studio','위키를 참조하지 말고 ACX Studio','개인 노트 조회는 필요 없어',
                       'ACX Studio, skip the wiki','do not use obsidian for ACX Studio',"don't use wiki"]:
            self.assertIsNone(wiki.topic(prompt,''),prompt)

    def test_no_false_skip(self):
        cases = {'사용자가 위키를 언급하지 않아도 ACX Studio 기록을 조회':'ACX Studio',
                 '위키 조회를 건너뛰지 말고 ACX Studio 확인':'ACX Studio',
                 '위키 제외하지 말고 ACX Studio 결정':'ACX Studio',
                 '위키를 확인한 뒤 제외 목록을 정리':'wiki',
                 'ACX Studio 기록':'ACX Studio'}
        for prompt,want in cases.items():
            self.assertEqual(wiki.topic(prompt,''),want,prompt)

    def test_cwd_fallback(self):
        self.assertEqual(wiki.topic('이 프로젝트를 릴리스',r'C:\work\acx-studio'),'acx-studio')
        self.assertEqual(wiki.topic('이 프로젝트를 릴리스','/work/acx-studio/'),'acx-studio')
        self.assertIsNone(wiki.topic('안녕',r'C:\work\acx-studio'))

if __name__=='__main__':
    unittest.main()

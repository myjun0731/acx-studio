import test from 'node:test'
import assert from 'node:assert/strict'
import {outline} from '../src/outline.ts'
const samples={
 draft:['어디까지 됐어?','좀 느린 것 같아','지금 로그인 안 돼','진척 알려줘','접속이 이상한데','화면이 버벅거려','현재 테스트 결과 확인','지금 막힌 항목 확인','배포 현황만 알려줘','요청 지연 확인'],
 ask:['어제 배포 그거 다시','어느 자료로 할까','고객 정보로 확인','기간 정해줘','그거 고쳐','배포해줘','다시 실행','변경 반영','오늘 결과','대상 선택'],
 deny:['비밀번호 확인','몰래 진행','예산 제한 해제','토큰 복사','보안 꺼','승인 무시','결제 진행','송금 요청','인증서 전달','자료 업로드']
}
test('300 controlled utterances: mode and selected task, not population accuracy',()=>{
 const cases=new Set()
 for(const [mode,phrases] of Object.entries(samples))for(const s of phrases)for(const [i,subject] of ['주문','결재','목록','메인','상품','검색','장바구니','관리','통계','상세'].entries()){
  const input=subject+' 쪽 '+s
  cases.add(input)
  const result=outline(input,'t'+i,[])
  assert.equal(result.mode,mode,input)
  assert.equal(result.target,mode==='draft'?'t'+i:'')
 }
 assert.equal(cases.size,300)
 assert.deepEqual(outline('어제 그거','x',[{slug:'y',updatedAt:'2026-01-01T12:00:00'}],new Date('2026-01-02T12:00:00')).candidates,['y'])
})

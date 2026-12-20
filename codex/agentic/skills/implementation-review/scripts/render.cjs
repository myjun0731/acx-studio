'use strict'
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fin = v => v !== null && v !== '' && Number.isFinite(Number(v))
const num = v => (fin(v) ? Number(v) : 0)
const usd = v => (fin(v) ? '$' + Number(v).toFixed(4) : '-')

function render(d) {
  d = d || {}
  const done = num(d.done), total = num(d.total)
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((done / total) * 100))) : 0
  const rows = Array.isArray(d.rows) ? d.rows : []
  const it = d.integration
  const [cls, label] = it == null ? ['wait', '통합 검증 대기 중'] : it.pass === true ? ['pass', '통합 검증 통과'] : ['fail', '통합 검증 실패']
  const body = rows.length
    ? rows.map(r => `<tr><td data-l="작업">${esc(r && r.id)}</td><td data-l="단계">${esc(r && r.phase)}${r?.held?'<br><span class="badge wait">'+(r.automatic?'반복 실패 보류':'보류')+'</span>':''}</td><td data-l="라운드">${esc(r && r.round)}</td><td data-l="세션">${esc(r?.session?.slice(0,8)||'–')} ${r?.resumed?'재사용':''}</td><td data-l="토큰">${esc(r?.usage?.tokens??'–')}${r?.usage?.unknown?' + 미확인':''}</td><td data-l="작업 잔액">${esc(usd(r?.usage?.remainingUSD))} ${esc(r?.usage?.reasons?.join(', '))}</td><td data-l="확인된 비용" class="n">${esc(usd(r && r.knownUSD))}</td></tr>`).join('')
    : '<tr><td colspan="7" class="empty">표시할 작업이 없습니다</td></tr>'
  const timeline=rows.map(r=>{
    const steps=(r?.timeline||[]).map(e=>`<li class="badge ${e.phase==='failed'?'fail':['passed','applied'].includes(e.phase)?'pass':'wait'}" title="${esc(e.time)}">${esc(e.round)}회 · ${esc(e.phase)}</li>`).join('');
    return `<article class="card"><strong>${esc(r?.id)}</strong> · 구현 Claude Code · 검토 GPT<ol style="display:flex;flex-wrap:wrap;gap:6px;padding:0">${steps||'<li class="badge wait">기록 없음</li>'}</ol></article>`;
  }).join('');
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>작업 진행 현황</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:#f4f6fb;color:#1c2333;line-height:1.5}
main{max-width:960px;margin:0 auto;padding:32px 16px}h1{font-size:1.6rem;margin:0 0 20px}h2{font-size:1.1rem;margin:28px 0 12px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.card{background:#fff;border-radius:14px;padding:16px 18px;box-shadow:0 1px 3px rgba(20,30,60,.08)}
.k{font-size:.85rem;color:#5b6478}.v{font-size:1.5rem;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums}
.bar{height:10px;background:#e3e7f0;border-radius:99px;overflow:hidden;margin-top:10px}.bar>i{display:block;height:100%;background:linear-gradient(90deg,#4f7cff,#7b5cff)}
.badge{display:inline-block;padding:4px 12px;border-radius:99px;font-weight:600;font-size:.95rem}.pass{background:#e3f7ea;color:#17803d}.fail{background:#fde8e8;color:#b42318}.wait{background:#eef0f5;color:#5b6478}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 1px 3px rgba(20,30,60,.08)}
th,td{padding:12px 14px;text-align:left;border-bottom:1px solid #edf0f5;word-break:break-all}th{background:#f8f9fc;font-size:.85rem;color:#5b6478}tr:last-child td{border-bottom:0}
.n{text-align:right;font-variant-numeric:tabular-nums}.empty{text-align:center;color:#8a93a6;padding:28px}
@media(max-width:600px){thead{display:none}table,tbody,tr,td{display:block;width:100%}tr{border-bottom:1px solid #edf0f5;padding:6px 0}td{border:0;padding:6px 14px;display:flex;justify-content:space-between;gap:12px;text-align:right}td::before{content:attr(data-l);color:#5b6478;font-size:.85rem;text-align:left}td.empty{display:block;text-align:center}td.empty::before{content:none}}
</style></head><body><main><h1>작업 진행 현황</h1><section class="cards">
<div class="card"><div class="k">진행률</div><div class="v">${esc(done)} / ${esc(total)} (${esc(pct)}%)</div><div class="bar" role="progressbar" aria-valuenow="${esc(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${esc(pct)}%"></i></div></div>
<div class="card"><div class="k">확인된 비용</div><div class="v">${esc(usd(d.knownUSD))}</div></div>
<div class="card"><div class="k">비용 미확인 호출</div><div class="v">${esc(num(d.unknownCalls))}건</div></div>
<div class="card"><div class="k">통합 검증 결과</div><div class="v"><span class="badge ${esc(cls)}">${esc(label)}</span></div></div>
</section><h2>작업별 상세</h2><table><thead><tr><th>작업</th><th>단계</th><th>라운드</th><th>세션</th><th>토큰</th><th>작업 잔액</th><th class="n">확인된 비용</th></tr></thead><tbody>${body}</tbody></table><h2>작업별 실행 이력</h2>${timeline}</main></body></html>`
}

module.exports = { render }

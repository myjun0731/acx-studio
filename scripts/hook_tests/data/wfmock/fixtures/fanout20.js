export const meta = {
  name: 'fanout20',
  description: 'wfmock fixture: one unbounded fan-out of 20 agents in one stage (the shape AC-026-2 forbids)',
  phases: [{ title: 'Verify', detail: '20 agents in one parallel()' }],
}

phase('Verify')
const out = await parallel(Array.from({ length: 20 }, (_, i) => () => agent(`check ${i}`, { phase: 'Verify', label: `verify:${i}` })))
return { status: 'ok', checked: out.length }

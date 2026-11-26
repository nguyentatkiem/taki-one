"""Validate arithmetic in the design fixtures. This is not a live payroll engine."""
from pathlib import Path
from decimal import Decimal as D
import json
f=json.loads((Path(__file__).parent/'demo_fixtures.json').read_text())
p=f['payroll'];gross=sum(D(p[k]) for k in ['base','allowance','bonus'])
assert gross==D(p['gross'])
tax_base=max(D(0),gross-D(p['employee_insurance_input'])-D(p['personal_relief_input']))
assert tax_base==D(p['tax_base']) and tax_base< D('10000000')
assert tax_base*D('.05')==D(p['pit'])
assert gross-D(p['employee_insurance_input'])-D(p['pit'])==D(p['net'])
t=f['time'];assert t['work_minutes']+t['paid_leave_minutes']==t['paid_regular_minutes']==t['scheduled_minutes']
l=f['leave'];assert D(l['opening'])+D(l['accrual'])-D(l['used'])-D(l['reserved'])==D(l['available'])
s=f['scorecard'];weights=list(map(D,s['weights']));assert sum(weights)==1
score=sum(min(D(a)/D(t)*100,D(s['cap']))*w for a,t,w in zip(s['actual'],s['target'],weights))
assert score==D(s['expected_score'])
assert 1-weights[s['missing_case']['missing_index']]==D(s['missing_case']['coverage']) and s['missing_case']['final_score'] is None
b=f['payments'];assert b['settled_count']+b['failed_count']+b['unknown_count']==b['obligations']
assert D(b['total'])==D(b['amount_each'])*b['obligations']
assert D(b['settled'])==D(b['amount_each'])*b['settled_count']
assert D(b['outstanding'])==D(b['total'])-D(b['settled'])
assert f['fixture_only'] and not f['live_rule_pack']
print('PASS: demo arithmetic, ledger totals, score completeness and payment reconciliation; no live payroll verified.')

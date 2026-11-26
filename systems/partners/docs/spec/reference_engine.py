"""Mã tham chiếu số học DEMO-A; không phải backend hoặc sổ chi trả production."""
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
import json

def integer(value, name):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(name + ' must be a nonnegative integer')
    return value

def target(eligible, collected, refunded, rate_bps=1000):
    for value,name in [(eligible,'eligible'),(collected,'collected'),(refunded,'refunded'),(rate_bps,'rate_bps')]:
        integer(value,name)
    if rate_bps > 10000:
        raise ValueError('rate_bps exceeds supported reference range')
    if refunded > min(eligible,collected):
        raise ValueError('refund exceeds supported allocated collection; review source')
    basis=max(0,min(eligible,collected)-refunded)
    return int((Decimal(basis)*Decimal(rate_bps)/Decimal(10000)).quantize(Decimal('1'),rounding=ROUND_HALF_UP))

class DeltaExample:
    """In-memory illustration only; production requires transactional persistent keys."""
    def __init__(self):
        self.total=0
        self.events={}
    def apply(self,key,new_target):
        integer(new_target,'new_target')
        if key in self.events:
            if self.events[key]['target'] != new_target:
                raise ValueError('idempotency key reused with different content')
            return {'delta':self.events[key]['delta'],'duplicate':True}
        delta=new_target-self.total
        self.events[key]={'target':new_target,'delta':delta}
        self.total=new_target
        return {'delta':delta,'duplicate':False}

def summarize(fixture):
    out=dict(gross_earned=0,reversed=0,net_earned=0,holding=0,available=0,reserved=0,paid=0,commissionable_collected=0,commissionable_refunded=0)
    for o in fixture['orders']:
        if o['currency']!='VND':
            raise ValueError('reference fixture supports VND only')
        if o['attribution']!='locked' or o['partner_id'] is None:
            continue
        gross=target(o['eligible_value'],o['collected'],0)
        net=target(o['eligible_value'],o['collected'],o['refunded'])
        if o['paid']>net:
            raise ValueError('post-payment recovery is outside this reference calculator')
        if o['maturity']=='holding' and o['paid']:
            raise ValueError('holding row cannot contain paid in this fixture')
        out['gross_earned']+=gross;out['reversed']+=gross-net;out['net_earned']+=net;out['paid']+=o['paid']
        if o['maturity']=='holding':out['holding']+=net
        elif o['maturity']=='matured':out['available']+=net-o['paid']
        else:raise ValueError('unknown maturity')
        if gross:
            out['commissionable_collected']+=min(o['eligible_value'],o['collected'])
            out['commissionable_refunded']+=o['refunded']
    return out

if __name__=='__main__':
    fixture=json.loads((Path(__file__).parent/'demo_fixture.json').read_text())
    result=summarize(fixture)
    assert result==fixture['expected']
    print(json.dumps(result,ensure_ascii=False,indent=2))

import unittest,json
from pathlib import Path
from reference_engine import target,DeltaExample,summarize

class ReferenceTests(unittest.TestCase):
    def test_full_collection(self):self.assertEqual(target(10000000,10000000,0),1000000)
    def test_partial_collection(self):self.assertEqual(target(6000000,3000000,0),300000)
    def test_partial_refund(self):self.assertEqual(target(5000000,5000000,3000000),200000)
    def test_full_refund(self):self.assertEqual(target(5000000,5000000,5000000),0)
    def test_zero_receipt(self):self.assertEqual(target(2000000,0,0),0)
    def test_cap_at_eligible(self):self.assertEqual(target(100,120,0),10)
    def test_cumulative_rounding(self):
        d=DeltaExample()
        self.assertEqual(d.apply('r1',target(30,15,0))['delta'],2)
        self.assertEqual(d.apply('r2',target(30,30,0))['delta'],1)
        self.assertEqual(d.total,3)
    def test_duplicate(self):
        d=DeltaExample();d.apply('r1',100)
        self.assertTrue(d.apply('r1',100)['duplicate']);self.assertEqual(d.total,100)
    def test_changed_duplicate(self):
        d=DeltaExample();d.apply('r1',100)
        with self.assertRaises(ValueError):d.apply('r1',101)
    def test_refund_delta(self):
        d=DeltaExample();d.apply('earn',500000)
        self.assertEqual(d.apply('refund',200000)['delta'],-300000)
    def test_invalid_input(self):
        for args in [(-1,0,0),(100,10,11),(100,10,0.5),(True,10,0)]:
            with self.assertRaises(ValueError):target(*args)
    def test_fixture(self):
        f=json.loads((Path(__file__).parent/'demo_fixture.json').read_text())
        self.assertEqual(summarize(f),f['expected'])

if __name__=='__main__':unittest.main(verbosity=2)

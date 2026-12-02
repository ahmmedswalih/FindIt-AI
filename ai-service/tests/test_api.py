"""Run only after Qdrant and the FastAPI service are started: py -m unittest tests.test_api"""
import os,unittest,urllib.request,json
BASE=os.getenv('AI_TEST_URL','http://127.0.0.1:8000')
def post(path,body):
 req=urllib.request.Request(BASE+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'});return json.load(urllib.request.urlopen(req,timeout=30))
@unittest.skipUnless(os.getenv('RUN_AI_INTEGRATION')=='1','requires local CLIP model and Qdrant')
class AIPipelineTests(unittest.TestCase):
 def test_text_embedding_is_real_clip_dimension(self):
  result=post('/ai/embed-text',{'text':'black backpack'})
  self.assertEqual(result['dimension'],512)
  self.assertEqual(len(result['embedding']),512)
 def test_missing_image_is_safe(self):
  result=post('/ai/match',{'lost':{'description':'black backpack','category':'Bags','location':'Library','date':'2025-04-20'},'found':{'description':'black backpack','category':'Bags','location':'Library','date':'2025-04-20'}});self.assertGreaterEqual(result['potential_match_score'],0);self.assertIsNone(result['breakdown']['image'])
 def test_cross_modal_candidate_index(self):
  post('/ai/index',{'item':{'id':90001,'report_type':'lost','title':'black backpack','description':'black backpack','category':'Bags'}});post('/ai/index',{'item':{'id':90002,'report_type':'found','title':'black backpack','description':'black backpack','category':'Bags'}});r=post('/ai/candidates',{'item':{'id':90001,'report_type':'lost','title':'black backpack','description':'black backpack'}});self.assertIn(90002,r['candidate_ids'])
if __name__=='__main__':unittest.main()

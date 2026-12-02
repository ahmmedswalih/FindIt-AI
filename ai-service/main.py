"""FindIt AI: local CLIP, EasyOCR, and Qdrant matching service."""
import io, os, re, uuid, urllib.request, logging, time
from datetime import datetime
from contextlib import asynccontextmanager
from typing import Optional
import numpy as np
import torch
from PIL import Image, ImageEnhance, ImageFilter, ImageOps, UnidentifiedImageError
from fastapi import FastAPI, File, HTTPException, UploadFile
from pydantic import BaseModel
from transformers import CLIPModel, CLIPProcessor
from dotenv import load_dotenv
from qdrant_client import QdrantClient
from qdrant_client.models import Distance, VectorParams, PointStruct, Filter, FieldCondition, MatchValue

load_dotenv()
MODEL_NAME=os.getenv('CLIP_MODEL','openai/clip-vit-base-patch32'); CACHE=os.getenv('MODEL_CACHE_DIR','.model-cache')
COLLECTION=os.getenv('QDRANT_COLLECTION','findit_assets'); QDRANT_URL=os.getenv('QDRANT_URL','http://127.0.0.1:6333')
WEIGHTS={k:float(os.getenv(k,v)) for k,v in {'TEXT_WEIGHT':'.25','IMAGE_WEIGHT':'.25','OCR_WEIGHT':'.25','LOCATION_WEIGHT':'.15','DATE_WEIGHT':'.05','CATEGORY_WEIGHT':'.05'}.items()}
OCR_MIN_CONFIDENCE=float(os.getenv('OCR_MIN_CONFIDENCE','.45')); OCR_MIN_DIGITS=int(os.getenv('OCR_MIN_IDENTIFIER_DIGITS','5')); OCR_MAX_DIMENSION=int(os.getenv('OCR_MAX_DIMENSION','1600'))
OCR_GENERIC_TERMS={x.strip().lower() for x in os.getenv('OCR_GENERIC_TERMS','doms,everyday,pen,pencil,phone,watch,black,white,blue').split(',') if x.strip()}
logging.basicConfig(level=os.getenv('LOG_LEVEL','INFO')); logger=logging.getLogger('findit.ai')
model=processor=qdrant=ocr_reader=None; DEVICE='cuda' if torch.cuda.is_available() else 'cpu'

class Item(BaseModel):
    id: Optional[int]=None; report_type: Optional[str]=None; title:str=''; description:str=''; category:str=''; color:str=''; location:str=''; date:str=''; image_url:Optional[str]=None; ocr_tokens:list[str]=[]
class MatchRequest(BaseModel): lost:Item; found:Item
class IndexRequest(BaseModel): item:Item

def unit(x):
    x=x.detach().cpu().numpy().astype('float32').flatten(); n=np.linalg.norm(x); return (x/(n or 1)).tolist()
def clean(s): return re.sub(r'[^a-z0-9 ]','',(s or '').lower()).strip()
def prompt(item): return ' '.join(x for x in [item.title,item.description,item.category,item.color] if x).strip() or 'campus lost item'
def point_id(item): return str(uuid.uuid5(uuid.NAMESPACE_URL,f'findit:{item.report_type}:{item.id}'))
def image_from_url(url):
    if not url:return None
    try:
        with urllib.request.urlopen(url,timeout=5) as r: data=r.read()
        im=Image.open(io.BytesIO(data)); im.verify(); return Image.open(io.BytesIO(data)).convert('RGB')
    except (OSError,ValueError,UnidentifiedImageError): return None

def text_vector(text):
    inputs=processor(text=[text],return_tensors='pt',padding=True,truncation=True).to(DEVICE)
    with torch.inference_mode():
        output=model.text_model(input_ids=inputs.input_ids,attention_mask=inputs.attention_mask)
        return unit(model.text_projection(output.pooler_output)[0])
def image_vector(image):
    inputs=processor(images=image,return_tensors='pt').to(DEVICE)
    with torch.inference_mode():
        output=model.vision_model(pixel_values=inputs.pixel_values)
        return unit(model.visual_projection(output.pooler_output)[0])
def cosine(a,b): return max(0.0,float(np.dot(a,b)))
def loc_score(a,b):
    a,b=clean(a),clean(b)
    if not a or not b:return None
    if a==b:return 1.0
    aw=set(a.split());bw=set(b.split());return len(aw&bw)/max(1,len(aw|bw))
def date_score(a,b):
    if not a or not b:return None
    try:return max(0.,1-abs((datetime.fromisoformat(a.replace('Z','+00:00'))-datetime.fromisoformat(b.replace('Z','+00:00'))).total_seconds()/86400)/14)
    except ValueError:return None
def cat_score(a,b): return 1.0 if clean(a) and clean(a)==clean(b) else (0.0 if a and b else None)

def normalized_tokens(text): return re.findall(r'[a-z0-9]+',clean(text))
def identifier(token): return len(token)>=4 and ((token.isdigit() and len(token)>=OCR_MIN_DIGITS) or (any(c.isalpha() for c in token) and any(c.isdigit() for c in token)))
def useful_token(token,confidence):
    if confidence<OCR_MIN_CONFIDENCE or len(token)<2:return False
    if token.isdigit() and len(token)<OCR_MIN_DIGITS:return False
    return token not in OCR_GENERIC_TERMS
def token_kind(token): return 'identifier' if identifier(token) else 'term'
def normalize_ocr_results(results):
    tokens={}
    for result in results:
        confidence=round(float(result.get('confidence',0)),3)
        for token in normalized_tokens(result.get('text','')):
            if useful_token(token,confidence): tokens[token]=max(tokens.get(token,0),confidence)
    return [{'token':token,'confidence':confidence,'type':token_kind(token)} for token,confidence in sorted(tokens.items())]
def ocr_quality(raw,tokens):
    return {'raw_result_count':len(raw),'useful_token_count':len(tokens),'identifier_count':sum(x['type']=='identifier' for x in tokens),'mean_useful_confidence':round(sum(x['confidence'] for x in tokens)/len(tokens),3) if tokens else 0}
def normalize_image(image,enhanced=False):
    image=ImageOps.exif_transpose(image).convert('RGB')
    if max(image.size)>OCR_MAX_DIMENSION:
        scale=OCR_MAX_DIMENSION/max(image.size); image=image.resize((max(1,int(image.width*scale)),max(1,int(image.height*scale))),Image.Resampling.LANCZOS)
    if enhanced:
        image=ImageEnhance.Contrast(image).enhance(1.5).filter(ImageFilter.UnsharpMask(radius=1.2,percent=130,threshold=3))
    return image
def read_ocr(image):
    values=ocr_reader.readtext(np.array(image),detail=1)
    return [{'text':str(value[1]),'confidence':round(float(value[2]),3)} for value in values]
def run_ocr(image):
    if not ocr_reader:return {'available':False,'status':'Unavailable','results':[],'normalized_text':'','useful_tokens':[],'attempts':[],'quality':{'reason':'EasyOCR disabled'},'processing_ms':0}
    start=time.perf_counter(); base=normalize_image(image); normal=read_ocr(base); tokens=normalize_ocr_results(normal); attempts=[{'rotation':0,'enhanced':False,'results':normal,'quality':ocr_quality(normal,tokens)}]; best={'rotation':0,'results':normal,'tokens':tokens}
    # Only use bounded alternate orientations/enhancement when the normal pass has no useful evidence.
    if not tokens:
        for rotation in (90,180,270):
            rotated=normalize_image(base.rotate(rotation,expand=True),enhanced=True); raw=read_ocr(rotated); found=normalize_ocr_results(raw); attempts.append({'rotation':rotation,'enhanced':True,'results':raw,'quality':ocr_quality(raw,found)})
            best_score=(sum(x['type']=='identifier' for x in found)*10,len(found),sum(x['confidence'] for x in found))
            current_score=(sum(x['type']=='identifier' for x in best['tokens'])*10,len(best['tokens']),sum(x['confidence'] for x in best['tokens']))
            if best_score>current_score:best={'rotation':rotation,'results':raw,'tokens':found}
    elapsed=round((time.perf_counter()-start)*1000)
    status='Completed' if best['tokens'] else 'NoUsefulText'
    normalized=' '.join(x['token'] for x in best['tokens'])
    return {'available':True,'status':status,'results':normal,'normalized_text':normalized,'useful_tokens':best['tokens'],'attempts':attempts,'quality':{**ocr_quality(best['results'],best['tokens']),'selected_rotation':best['rotation'],'normal_quality':attempts[0]['quality']},'processing_ms':elapsed}

def ocr_similarity(a,b):
    left={token for token in a if token not in OCR_GENERIC_TERMS}; right={token for token in b if token not in OCR_GENERIC_TERMS}
    if not left or not right:return None,{'used':False,'reason':'Reliable OCR was unavailable for one or both reports','shared_tokens':[]}
    shared=left&right; shared_ids=[token for token in shared if identifier(token)]
    if shared_ids:return 1.0,{'used':True,'reason':'Exact distinctive OCR identifier match','shared_tokens':sorted(shared_ids),'identifier_match':True}
    shared_terms=sorted(shared)
    # A lone common word/brand is not OCR evidence. Require two independent useful terms.
    if len(shared_terms)<2:return None,{'used':False,'reason':'No distinctive OCR token overlap','shared_tokens':shared_terms}
    score=min(.75,len(shared_terms)/max(2,len(left|right)))
    return score,{'used':True,'reason':'Multiple reliable OCR terms overlap','shared_tokens':shared_terms,'identifier_match':False}
def stored_vectors(item):
    if not item.id or not item.report_type:return None
    try:return qdrant.retrieve(COLLECTION,[point_id(item)],with_vectors=True)[0].vector
    except Exception:return None
def vectors(item):
    cached=stored_vectors(item) or {}; text=cached.get('text') or text_vector(prompt(item)); image=cached.get('image')
    if not image:
        im=image_from_url(item.image_url); image=image_vector(im) if im else None
    return text,image
def score(lost,found):
    lt,li=vectors(lost);ft,fi=vectors(found); ocr,ocr_meta=ocr_similarity(lost.ocr_tokens,found.ocr_tokens)
    signals={'text':cosine(lt,ft),'image':cosine(li,fi) if li and fi else None,'ocr':ocr,'location':loc_score(lost.location,found.location),'date':date_score(lost.date,found.date),'category':cat_score(lost.category,found.category)}
    mapping={'text':'TEXT_WEIGHT','image':'IMAGE_WEIGHT','ocr':'OCR_WEIGHT','location':'LOCATION_WEIGHT','date':'DATE_WEIGHT','category':'CATEGORY_WEIGHT'}; available={k:v for k,v in signals.items() if v is not None}; total=sum(WEIGHTS[mapping[k]] for k in available); final=sum(v*WEIGHTS[mapping[k]] for k,v in available.items())/total if total else 0
    reasons=[]
    if signals['text'] and signals['text']>.45:reasons.append('Similar description')
    if signals['image'] and signals['image']>.55:reasons.append('Similar image')
    if ocr_meta['used']:reasons.append(ocr_meta['reason'])
    if signals['category']==1:reasons.append('Same category')
    if signals['location'] and signals['location']>.25:reasons.append('Nearby location')
    return {'potential_match_score':round(final*100,1),'reasons':reasons or ['Related report details'],'breakdown':{k:None if v is None else round(v,3) for k,v in signals.items()},'ocr_evidence':ocr_meta}
def ensure_collection():
    if not qdrant.collection_exists(COLLECTION):qdrant.create_collection(COLLECTION,vectors_config={'text':VectorParams(size=512,distance=Distance.COSINE),'image':VectorParams(size=512,distance=Distance.COSINE)})
def initialize():
    global model,processor,qdrant,ocr_reader
    model=CLIPModel.from_pretrained(MODEL_NAME,cache_dir=CACHE).to(DEVICE).eval();processor=CLIPProcessor.from_pretrained(MODEL_NAME,cache_dir=CACHE);qdrant=QdrantClient(url=QDRANT_URL,timeout=8);ensure_collection()
    if os.getenv('OCR_ENABLED','true').lower()=='true':
        import easyocr;ocr_reader=easyocr.Reader(['en'],gpu=(DEVICE=='cuda'),verbose=False)
@asynccontextmanager
async def lifespan(app):
    try:initialize()
    except Exception as e:
        global model,processor,qdrant,ocr_reader
        model=processor=qdrant=ocr_reader=None; logger.exception('AI initialization warning: %s',e)
    yield
app=FastAPI(title='FindIt AI Real Multimodal Service',lifespan=lifespan)
def ready():
    if not model or not qdrant:raise HTTPException(503,'AI service model or vector database is unavailable')
@app.post('/ai/embed-text')
def embed_text(body:dict):ready();embedding=text_vector(body.get('text',''));return {'embedding':embedding,'dimension':len(embedding),'model':MODEL_NAME}
@app.post('/ai/embed-image')
async def embed_image(image:UploadFile=File(...)):
    ready()
    if not (image.content_type or '').startswith('image/'):raise HTTPException(400,'An image file is required')
    try:
        embedding=image_vector(Image.open(io.BytesIO(await image.read())).convert('RGB'));return {'embedding':embedding,'dimension':len(embedding),'model':MODEL_NAME}
    except (UnidentifiedImageError,OSError):raise HTTPException(400,'Unreadable or corrupt image')
@app.post('/ai/index')
def index(body:IndexRequest):
    ready(); item=body.item
    if item.report_type not in ('lost','found') or not item.id:raise HTTPException(400,'item id and report_type are required')
    try:
        t,i=vectors(item); vectors_data={'text':t}
        if i:vectors_data['image']=i
        qdrant.upsert(COLLECTION,[PointStruct(id=point_id(item),vector=vectors_data,payload={'item_id':item.id,'report_type':item.report_type,'category':item.category})])
        logger.info('Indexed %s:%s (image=%s)',item.report_type,item.id,bool(i));return {'indexed':True,'has_image':bool(i)}
    except Exception as e:
        logger.exception('Indexing failed for %s:%s',item.report_type,item.id);raise HTTPException(500,'Unable to index report') from e
@app.post('/ai/match')
def match(body:MatchRequest):ready();return score(body.lost,body.found)
@app.post('/ai/candidates')
def candidates(body:IndexRequest):
    ready();item=body.item
    if item.report_type not in ('lost','found'):raise HTTPException(400,'report_type must be lost or found')
    try:
        t,i=vectors(item); other='found' if item.report_type=='lost' else 'lost';f=Filter(must=[FieldCondition(key='report_type',match=MatchValue(value=other))]);hits={}
        for name,v in [('text',t),('image',i)]:
            if not v:continue
            response=qdrant.query_points(COLLECTION,query=v,using=name,query_filter=f,limit=10,with_payload=True).points
            for p in response:hits[p.payload['item_id']]=max(hits.get(p.payload['item_id'],-1),p.score)
        result=[x[0] for x in sorted(hits.items(),key=lambda x:x[1],reverse=True)[:5]];logger.info('Retrieved %s opposite-type candidate(s) for %s:%s',len(result),item.report_type,item.id);return {'candidate_ids':result}
    except Exception as e:
        logger.exception('Candidate retrieval failed for %s:%s',item.report_type,item.id);raise HTTPException(500,'Unable to retrieve candidates') from e
@app.post('/ai/ocr')
async def ocr(image:UploadFile=File(...)):
    ready()
    if not (image.content_type or '').startswith('image/'):raise HTTPException(400,'An image file is required')
    try:return run_ocr(Image.open(io.BytesIO(await image.read())))
    except (UnidentifiedImageError,OSError):raise HTTPException(400,'Unreadable or corrupt image')
    except Exception as e:logger.exception('OCR failed');raise HTTPException(500,'OCR processing failed') from e
@app.delete('/ai/index/{report_type}/{item_id}')
def delete_index(report_type:str,item_id:int):
    ready();qdrant.delete(COLLECTION,points_selector=[str(uuid.uuid5(uuid.NAMESPACE_URL,f'findit:{report_type}:{item_id}'))]);return {'deleted':True}
@app.get('/health')
def health():return {'status':'ok' if model and qdrant else 'degraded','model':MODEL_NAME,'device':DEVICE,'collection':COLLECTION,'weights':WEIGHTS,'ocr_enabled':bool(ocr_reader)}

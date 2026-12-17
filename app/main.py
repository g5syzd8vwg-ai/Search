import os, hmac
from datetime import datetime, timezone
from fastapi import FastAPI, Depends, Header, HTTPException
from fastapi.responses import HTMLResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from sqlalchemy import desc
from pydantic import BaseModel, Field
from .db import Base, engine, SessionLocal
from .models import Topic, Item, PushSubscription

Base.metadata.create_all(bind=engine)
app = FastAPI(title="Internet Intelligence Monitor", version="0.1.1")
app.mount("/static", StaticFiles(directory="app/static"), name="static")

def db_session():
    db=SessionLocal()
    try: yield db
    finally: db.close()
def auth(x_iim_token: str | None = Header(default=None)):
    expected=os.getenv("APP_ACCESS_TOKEN", "")
    if not expected: raise HTTPException(503, "APP_ACCESS_TOKEN is not configured")
    if not x_iim_token or not hmac.compare_digest(x_iim_token, expected): raise HTTPException(401, "Invalid access token")
    return True
class TopicIn(BaseModel):
    name: str = Field(min_length=2, max_length=180)
    query: str = Field(min_length=3)
    languages: str = "en,ru"
    domains: str = ""
    exclusions: str = ""
    priority: str = "Medium"
    active: bool = True
class SubscriptionIn(BaseModel):
    endpoint: str
    keys: dict

@app.get("/", response_class=HTMLResponse)
def home(): return FileResponse("app/static/index.html")
@app.get("/manifest.webmanifest")
def manifest(): return FileResponse("app/static/manifest.webmanifest", media_type="application/manifest+json")
@app.get("/sw.js")
def sw(): return FileResponse("app/static/sw.js", media_type="application/javascript")
@app.get("/api/health")
def health(): return {"status":"ok", "service":"IIM", "version":"0.1.1", "time":datetime.now(timezone.utc).isoformat()}
@app.get("/api/config")
def config(_=Depends(auth)):
    return {"vapid_public_key":os.getenv("VAPID_PUBLIC_KEY", ""), "search_interval_minutes":60}
@app.get("/api/topics")
def topics(db:Session=Depends(db_session), _=Depends(auth)):
    rows=db.query(Topic).order_by(desc(Topic.created_at)).all()
    return [topic_dict(t) for t in rows]
def topic_dict(t):
    return {"id":t.id,"name":t.name,"query":t.query,"languages":t.languages,"domains":t.domains,"exclusions":t.exclusions,"priority":t.priority,"active":t.active}
@app.post("/api/topics")
def create_topic(payload:TopicIn, db:Session=Depends(db_session), _=Depends(auth)):
    if payload.priority not in ["Critical","High","Medium","Low"]: raise HTTPException(400,"Invalid priority")
    t=Topic(**payload.model_dump()); db.add(t); db.commit(); db.refresh(t); return topic_dict(t)
@app.put("/api/topics/{topic_id}")
def update_topic(topic_id:int,payload:TopicIn,db:Session=Depends(db_session),_=Depends(auth)):
    t=db.get(Topic,topic_id)
    if not t: raise HTTPException(404,"Topic not found")
    for k,v in payload.model_dump().items(): setattr(t,k,v)
    db.commit(); db.refresh(t); return topic_dict(t)
@app.delete("/api/topics/{topic_id}")
def delete_topic(topic_id:int,db:Session=Depends(db_session),_=Depends(auth)):
    t=db.get(Topic,topic_id)
    if not t: raise HTTPException(404,"Topic not found")
    db.delete(t); db.commit(); return {"ok":True}
@app.get("/api/items")
def items(limit:int=100,topic_id:int|None=None,db:Session=Depends(db_session),_=Depends(auth)):
    q=db.query(Item).order_by(desc(Item.discovered_at))
    if topic_id: q=q.filter(Item.topic_id==topic_id)
    return [{"id":i.id,"topic_id":i.topic_id,"topic":i.topic.name if i.topic else "","title":i.title,"url":i.url,"source":i.source,"summary":i.summary,"severity":i.severity,"relevance":i.relevance,"discovered_at":i.discovered_at.isoformat()} for i in q.limit(min(max(limit,1),300)).all()]
@app.post("/api/push/subscribe")
def subscribe(payload:SubscriptionIn,db:Session=Depends(db_session),_=Depends(auth)):
    old=db.query(PushSubscription).filter_by(endpoint=payload.endpoint).first()
    if old: old.p256dh=payload.keys.get("p256dh",""); old.auth=payload.keys.get("auth","")
    else: db.add(PushSubscription(endpoint=payload.endpoint,p256dh=payload.keys.get("p256dh",""),auth=payload.keys.get("auth","")))
    db.commit(); return {"ok":True}
@app.post("/api/push/test")
def test_push(db:Session=Depends(db_session),_=Depends(auth)):
    from worker.monitor import send_push
    count=send_push(db,{"title":"IIM: тестовое уведомление","body":"Push-уведомления настроены.","url":"/"})
    return {"sent":count}
@app.get("/api/export")
def export(db:Session=Depends(db_session),_=Depends(auth)):
    return {"exported_at":datetime.now(timezone.utc).isoformat(),"topics":[topic_dict(t) for t in db.query(Topic).all()],"items":[{"topic_id":i.topic_id,"title":i.title,"url":i.url,"summary":i.summary,"severity":i.severity,"discovered_at":i.discovered_at.isoformat()} for i in db.query(Item).all()]}

import os, re, json, hashlib, logging
from datetime import datetime, timezone
from urllib.parse import urlparse
import requests, feedparser
from sqlalchemy.orm import Session
from app.db import SessionLocal, Base, engine
from app.models import Topic, Item, PushSubscription

logging.basicConfig(level=os.getenv("LOG_LEVEL","INFO")); log=logging.getLogger("iim")
FIRECRAWL_URL="https://api.firecrawl.dev/v1/search"
def clean(s): return re.sub(r"\\s+"," ",str(s or "")).strip()
_STOP = {"about","after","before","from","with","that","this","into","over","under","для","при","как","или","это","что","the","and","for","are","was","were","на","по","из","все","новый","новая","новые"}
def analyze(title,description,topic):
    text=f"Title: {title}\\nDescription: {description}\\nMonitoring topic: {topic}"
    if os.getenv("OPENAI_API_KEY"):
        try:
            from openai import OpenAI
            client=OpenAI(api_key=os.getenv("OPENAI_API_KEY"))
            out=client.chat.completions.create(model=os.getenv("OPENAI_MODEL","gpt-4.1-mini"),temperature=0,response_format={"type":"json_object"},messages=[{"role":"system","content":"Assess whether a web result matches the monitoring topic. Return JSON: relevant (boolean), summary (one or two concise sentences in Russian), relevance (0..1), severity (Critical|High|Medium|Low), language (short code). Do not invent facts."},{"role":"user","content":text}])
            data=json.loads(out.choices[0].message.content)
            if not data.get("relevant"): return None
            data["relevance"] = max(0.0, min(1.0, float(data.get("relevance", 0.5))))
            if data.get("severity") not in {"Critical","High","Medium","Low"}: data["severity"] = "Medium"
            return data
        except Exception as e: log.warning("AI analysis failed; using conservative keyword match: %s",e)
    terms={w.lower() for w in re.findall(r"[\\wА-Яа-яЁё-]{3,}", topic) if w.lower() not in _STOP}
    haystack=(clean(title)+" "+clean(description)).lower()
    hits={w for w in terms if w in haystack}
    if not terms or not hits: return None
    relevance=min(0.85, 0.35 + 0.5*len(hits)/len(terms))
    return {"relevant":True,"summary":clean(description)[:600] or "Новая публикация содержит совпадения с ключевыми словами темы.","relevance":relevance,"severity":"Low","language":""}
def search_firecrawl(topic):
    key=os.getenv("FIRECRAWL_API_KEY")
    if not key: log.warning("FIRECRAWL_API_KEY missing; search skipped"); return []
    q=topic.query
    if topic.languages: q += " " + " OR ".join(x.strip() for x in topic.languages.split(",") if x.strip())
    params={"query":q,"limit":10}
    domains=[x.strip() for x in topic.domains.splitlines() if x.strip()]
    if domains: params["sources"]=["web"]
    r=requests.post(FIRECRAWL_URL,headers={"Authorization":f"Bearer {key}","Content-Type":"application/json"},json=params,timeout=45)
    r.raise_for_status(); data=r.json()
    results=data.get("data",[]) or data.get("results",[])
    excluded=[x.strip().lower() for x in topic.exclusions.splitlines() if x.strip()]
    out=[]
    for x in results:
        url=x.get("url") or x.get("link") or ""
        if not url.startswith("http"): continue
        host=urlparse(url).netloc.lower()
        if domains and not any(host==d.lower() or host.endswith("."+d.lower()) for d in domains): continue
        if any(e in (url+" "+x.get("title","")).lower() for e in excluded): continue
        out.append({"url":url,"title":clean(x.get("title") or "Без заголовка"),"description":clean(x.get("description") or x.get("markdown") or ""),"source":host})
    return out
def url_hash(url): return hashlib.sha256(url.split("#")[0].rstrip("/").encode()).hexdigest()
def send_push(db:Session,payload):
    from pywebpush import webpush, WebPushException
    private=os.getenv("VAPID_PRIVATE_KEY"); subject=os.getenv("VAPID_SUBJECT","mailto:admin@example.com")
    if not private: return 0
    sent=0
    for sub in db.query(PushSubscription).all():
        try:
            webpush({"endpoint":sub.endpoint,"keys":{"p256dh":sub.p256dh,"auth":sub.auth}},json.dumps(payload,ensure_ascii=False),vapid_private_key=private,vapid_claims={"sub":subject})
            sent+=1
        except WebPushException as e:
            status=getattr(getattr(e,"response",None),"status_code",None)
            log.warning("Push delivery failed (status=%s): %s",status,e)
            if status in (404,410): db.delete(sub)
    db.commit()
    return sent
def run():
    Base.metadata.create_all(bind=engine); db=SessionLocal(); added=0
    try:
        for topic in db.query(Topic).filter_by(active=True).all():
            try: results=search_firecrawl(topic)
            except Exception as e: log.exception("Search failed for %s: %s",topic.name,e); continue
            for r in results:
                digest=url_hash(r["url"])
                if db.query(Item.id).filter_by(topic_id=topic.id,url_hash=digest).first(): continue
                verdict=analyze(r["title"],r["description"],topic.query)
                if not verdict: continue
                item=Item(topic_id=topic.id,title=r["title"],url=r["url"],source=r["source"],summary=verdict.get("summary",""),language=verdict.get("language",""),relevance=float(verdict.get("relevance",0)),severity=verdict.get("severity",topic.priority),url_hash=digest)
                db.add(item); db.commit(); db.refresh(item); added+=1
                send_push(db,{"title":f"IIM · {item.severity}: {item.title[:100]}","body":f"{topic.name}: {item.summary[:180]}","url":item.url})
        log.info("Monitoring complete; new items=%s",added)
    finally: db.close()
if __name__=="__main__": run()

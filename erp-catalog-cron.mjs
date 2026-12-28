// Only public metadata from the three LEMATEC channel tabs. No media downloads.
const channel='UCeWrmRQ-mTIZPykcgbiVnHQ';
const tabs=[['videos','長影片'],['shorts','Shorts'],['streams','直播']];
const headers={'Accept-Language':'en-US,en;q=0.9'};
function category(s){
 for(const [p,c] of [[/sandblast|blasting|abrasive|rust|paint removal|glass bead|walnut/i,'噴砂槍'],
 [/regulator|pressure|gauge|filter|separator|moisture|oil|air dryer/i,'調壓 / 噴槍'],
 [/tire|tyre|inflator/i,'胎壓工具'],[/impact|ratchet|grinder|sander|die grinder|air tool|eraser|wrench/i,'氣動工具'],
 [/warranty|app|exhibition|tite|lematec/i,'品牌 / 展示']])if(p.test(s))return c;
 return '未分類';
}
function numeric(text){
 const s=String(text||'').replaceAll(',','').trim().match(/^(\d+)(?: views?)?$/i);
 return s?Number(s[1]):null;
}
export function parseCard(card,kind){
 const v=card.lockupViewModel, s=card.shortsLockupViewModel, legacy=card.videoRenderer||card.reelItemRenderer;
 const id=v?.contentId||s?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId||legacy?.videoId;
 const title=(v?.metadata?.lockupMetadataViewModel?.title?.content||s?.overlayMetadata?.primaryText?.content||
   legacy?.title?.runs?.[0]?.text||legacy?.headline?.simpleText||'').trim();
 if(!/^[\w-]{11}$/.test(id||'')||!title)throw Error('CATALOG_CARD');
 const clock=v?.contentImage?.thumbnailViewModel?.overlays?.find(x=>x.thumbnailBottomOverlayViewModel)?.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text||legacy?.lengthText?.simpleText;
 const views=v?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content||
    s?.overlayMetadata?.secondRow?.metadataParts?.[0]?.text?.content||legacy?.viewCountText?.simpleText;
 const models=title.toUpperCase().match(/\b(?:(?:AS|DAR|AI|GA)[- ]?\d+|AFR|LE[- ]?[A-Z]{1,4}[- ]?\d+)[A-Z0-9-]*/g)||[];
 return {video_id:id,title,video_type:kind,category:category(title),model:[...new Set(models.map(x=>x.replaceAll(' ','-')))].join(' / '),
   keywords:(title.toLowerCase().match(/[a-z0-9#-]{3,}/g)||[]).filter(w=>!['the','and','with','for','this','that','your','how','what','why','our','use'].includes(w)).join(' ').slice(0,500),
   duration_seconds:/^\d+(?::\d\d){1,2}$/.test(clock)?clock.split(':').reduce((n,x)=>60*n+Number(x),0):null,view_count:numeric(views)};
}
export async function catalog(request=fetch){
 const rows=new Map(),sizes=[];
 for(const [tab,kind] of tabs){
  const resp=await request('https://www.youtube.com/@lematecprotools/'+tab,{headers,signal:AbortSignal.timeout(20000)});
  if(!resp.ok)throw Error('CATALOG_SOURCE');
  const page=await resp.text();
  const data=JSON.parse(page.match(/var ytInitialData = (.+?);<\/script>/)?.[1]||'{}');
  if(data.metadata?.channelMetadataRenderer?.externalId!==channel)throw Error('CATALOG_CHANNEL');
  const ver=page.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/)?.[1];
  let items=data.contents.twoColumnBrowseResultsRenderer.tabs.find(t=>t.tabRenderer?.selected)?.tabRenderer.content.richGridRenderer.contents;
  let count=0;
  const tokens=new Set();
  for(;;){
   if(!items?.length)throw Error('CATALOG_EMPTY');
   for(const item of items){
    if(item.continuationItemRenderer)continue;
    const row=parseCard(item.richItemRenderer?.content||{},kind);
    if(!rows.has(row.video_id))rows.set(row.video_id,row);
    count++;
   }
   const next=items.find(i=>i.continuationItemRenderer)?.continuationItemRenderer;
   if(!next)break;
   const token=next.continuationEndpoint?.continuationCommand?.token;
   if(!ver||!token||tokens.has(token)||tokens.size>=30)throw Error('CATALOG_CURSOR');
   tokens.add(token);
   const r=await request('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false',{method:'POST',
      headers:{...headers,'Content-Type':'application/json'},signal:AbortSignal.timeout(20000),
      body:JSON.stringify({context:{client:{clientName:'WEB',clientVersion:ver,hl:'en'}},continuation:token})});
   if(!r.ok)throw Error('CATALOG_NEXT');
   const more=await r.json();
   items=(more.onResponseReceivedActions||more.onResponseReceivedEndpoints||[]).find(x=>x.appendContinuationItemsAction)?.appendContinuationItemsAction.continuationItems;
  }
  sizes.push(count);
 }
 return {rows:[...rows.values()],sizes};
}
export async function syncCatalog(db,slot,request=fetch){
 const {rows,sizes}=await catalog(request);
 const before=await db('/rest/v1/erp_video_library?select=video_id&channel_id=eq.'+channel+'&limit=1000');
 if(!Array.isArray(before)||!before.length||rows.length<before.length*.90)throw Error('CATALOG_PARTIAL');
 const stamp=new Date(slot).toISOString();
 const changed=await db('/rest/v1/rpc/erp_sync_lematec_catalog',{method:'POST',body:JSON.stringify({batch:rows,scheduled_at:stamp})});
 const confirm=await db('/rest/v1/video_library_public?select=video_id&synced_at=eq.'+encodeURIComponent(stamp)+'&limit=1000');
 if(!Array.isArray(confirm)||!confirm.length||confirm.length!==changed)throw Error('CATALOG_READBACK');
 return {videos:rows.length,verified:confirm.length,tabs:sizes};
}

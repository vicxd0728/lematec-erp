// The public projection has no business fields, record identifiers or actions.
// No URL, parameters, request body, role, cookies or headers are passed upstream.
const headers = {
  'Content-Type': 'text/plain; charset=UTF-8',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, noarchive, nosnippet',
  'Cache-Control': 'public, max-age=45, must-revalidate',
};
const output = (value, time) => new Response('ERP_SIGNAL_V1 ' + value + ' ' + new Date(time).toISOString() + '\n',{headers});
export async function pulse(service, now) {
  try {
    const res = await service.fetch('https://erp.private/maintenance', {
      method:'GET', redirect:'manual', signal:AbortSignal.timeout(10000)
    });
    if (res.status !== 200) throw Error();
    const {checkedAt,incidents} = await res.json();
    const at = Date.parse(checkedAt);
    if (!Number.isFinite(at) || Math.abs(at-now)>60000 || !Array.isArray(incidents)
        || incidents.length>60 || incidents.some(v=>typeof v!=='string' ||
          !/^(?:watch|(?:video|mirror)-\d{13}-(?:failed|missing|timeout|review|duplicate|changed|late|mismatch|invalid))$/.test(v))) throw Error();
    if (!incidents.length) return output('OK',at);
    const tags = [...new Set(incidents)].sort().join('|');
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(tags));
    const tag=Array.from(new Uint8Array(hash,0,8),x=>x.toString(16).padStart(2,'0')).join('');
    return output('ALERT-'+tag,at);
  } catch {return output('UNKNOWN',now)}
}
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if (request.method!=='GET'||url.pathname!=='/v1/health'||url.search) return new Response(null,{status:404});
    const key=new Request(url.origin+'/v1/health');
    const cache=globalThis.caches?.default;
    const hit=await cache?.match(key).catch(()=>null);
    if(hit)return hit;
    const response=await pulse(env.CHECK,Date.now());
    if(cache)ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
    return response;
  }
};

import { z } from 'zod';
import type { LiteratureHit, LiteratureSearch } from '../src/tasks/literature.js';

const inputSchema = z.object({ query:z.string().trim().min(2,'请至少输入两个字符。').max(280) }).strict();
const string = z.string().nullish();
const crossrefRecord = z.object({
  DOI:z.string(),title:z.array(z.string()).nullish(),abstract:string,publisher:string,
  'container-title':z.array(z.string()).nullish(),issued:z.object({'date-parts':z.array(z.array(z.number().nullable()))}).nullish(),
});
const dataciteRecord = z.object({attributes:z.object({
  doi:z.string(),titles:z.array(z.object({title:z.string()})),publicationYear:z.number().nullish(),
  publisher:z.union([z.string(),z.object({name:z.string()})]).nullish(),
  descriptions:z.array(z.object({description:z.string(),descriptionType:string})).nullish(),
})});

function plain(value:string|null|undefined, limit:number) {
  return (value ?? '').replace(/<[^>]{1,250}>/g,' ').replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, entity =>
    ({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&nbsp;':' '}[entity] ?? ' '))
    .replace(/\s+/g,' ').trim().slice(0,limit);
}
async function metadata(url:URL, fetcher:typeof fetch) {
  const response=await fetcher(url,{headers:{Accept:'application/json','User-Agent':'Chasey-Research/0.5 (local literature search)'},signal:AbortSignal.timeout(16000)});
  if (!response.ok || !response.body) throw Error('HTTP '+response.status);
  const chunks:Buffer[]=[]; let size=0;
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    size+=part.byteLength;
    if (size>3*1024*1024) throw Error('检索结果过大');
    chunks.push(Buffer.from(part));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function papers(query:string,fetcher:typeof fetch):Promise<LiteratureHit[]> {
  const url=new URL('https://api.crossref.org/works');
  url.searchParams.set('query.bibliographic',query); url.searchParams.set('rows','10');
  url.searchParams.set('select','DOI,title,abstract,container-title,publisher,issued');
  const data=z.object({message:z.object({items:z.array(z.unknown())})}).parse(await metadata(url,fetcher));
  const items=data.message.items.flatMap(raw=>{const r=crossrefRecord.safeParse(raw);return r.success?[r.data]:[];});
  return items.map(p=>({provider:'Crossref',doi:p.DOI,title:plain(p.title?.[0],400),year:p.issued?.['date-parts'][0]?.[0] ?? undefined,
    venue:plain(p['container-title']?.[0] || p.publisher,160),abstract:plain(p.abstract,5000)}));
}
async function records(query:string,fetcher:typeof fetch):Promise<LiteratureHit[]> {
  const url=new URL('https://api.datacite.org/dois');
  url.searchParams.set('query',query); url.searchParams.set('page[size]','10');
  const data=z.object({data:z.array(z.unknown())}).parse(await metadata(url,fetcher));
  const items=data.data.flatMap(raw=>{const r=dataciteRecord.safeParse(raw);return r.success?[r.data]:[];});
  return items.map(({attributes:p})=>({provider:'DataCite',doi:p.doi,title:plain(p.titles[0]?.title,400),year:p.publicationYear ?? undefined,
    venue:plain(typeof p.publisher==='string'?p.publisher:p.publisher?.name,160),
    abstract:plain(p.descriptions?.find(d=>d.descriptionType==='Abstract')?.description,5000)}));
}
export async function searchWorkflowLiterature(input:unknown,fetcher:typeof fetch=fetch):Promise<LiteratureSearch> {
  const {query}=inputSchema.parse(input);
  const results=await Promise.allSettled([papers(query,fetcher),records(query,fetcher)]);
  const hits=new Map<string,LiteratureHit>(), issues:string[]=[];
  for(const [i,r] of results.entries()) {
    if(r.status==='rejected'){issues.push((i===0?'Crossref':'DataCite')+' 暂时无法返回结果。');continue;}
    for(const hit of r.value){
      const key=hit.doi.toLowerCase();
      if(!hit.title || !/^10\.\d{4,9}\/[^\s\u0000-\u001f]+$/i.test(key)) continue;
      const first=hits.get(key);
      if(!first || !first.abstract && hit.abstract) hits.set(key,hit);
    }
  }
  return {hits:[...hits.values()],issues};
}

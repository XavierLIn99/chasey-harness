// @vitest-environment node
import { expect, test } from 'vitest';
import { searchWorkflowLiterature } from '../task-server/workflow-literature';

test('merges DOI results, skips invalid records and keeps explicit search terms separate from sources',async()=>{
  const urls:URL[]=[];
  const hit={DOI:'10.12345/TEST',title:['a material'],abstract:'<jats:p>Geometry &amp; energy.</jats:p>',issued:{'date-parts':[[2024,2,1]]}};
  const other={doi:'10.2345/MODE',titles:[{title:'mode vectors'}],publisher:{name:'Archive'},publicationYear:2021,descriptions:[{descriptionType:'Abstract',description:'A dataset.'}]};
  const query='band gap & frequency';
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));urls.push(url);
    return Response.json(url.hostname==='api.crossref.org'?{message:{items:[{bad:1},hit]}}:
      {data:[{attributes:{...other,doi:'10.12345/test',descriptions:[]}},{attributes:other}]});
  };
  const result=await searchWorkflowLiterature({query},fetcher);
  expect(result.issues).toEqual([]);expect(result.hits.map(h=>h.doi)).toEqual(['10.12345/TEST','10.2345/MODE']);
  expect(result.hits[0]).toMatchObject({year:2024,abstract:'Geometry & energy.'});
  expect(urls.map(u=>u.hostname)).toEqual(['api.crossref.org','api.datacite.org']);
  for(const url of urls) expect(url.searchParams.get('query')??url.searchParams.get('query.bibliographic')).toBe(query);
  await expect(searchWorkflowLiterature({query,excerpt:'private'},fetcher)).rejects.toThrow();
});
test('returns partial literature search results when one provider throttles',async()=>{
  const r=await searchWorkflowLiterature({query:'vibration'},async input=>String(input).includes('crossref.org')
    ? new Response('',{status:429}):Response.json({data:[{attributes:{doi:'10.2323/x',titles:[{title:'dataset'}]}}]}));
  expect(r.issues).toHaveLength(1);expect(r.hits[0].provider).toBe('DataCite');
});

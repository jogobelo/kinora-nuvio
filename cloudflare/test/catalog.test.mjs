import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeWorker} from '../dist/worker.mjs';
import {startServer} from '../server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const origin='https://kinora.example';
const day=delta=>new Date(Date.now()+delta*86400000).toISOString().slice(0,10);
const row=(type='movie',id='tt1234567')=>({type,id,name:'Testovací príbeh',releaseInfo:'2026',poster:'https://images.example/poster.jpg',background:'https://images.example/back.jpg',description:'Synthetic fixture',secret:'must-not-expose'});
const episode={id:'tt1234567:1:2',season:1,episode:2,title:'Testovacia epizóda'};
function fixture({auto=true,minimum='all',catalogFail=false,badRedirect=false,searchRows,tmdb='',translationFails=false,recentFixture=false}={}){
 const records=new Map(),calls=[];
 const env={KINORA_SECRET:Buffer.alloc(32,42).toString('base64url'),SESSIONS:{get:async k=>records.get(k),put:async(k,v)=>records.set(k,v)}};
 const fetcher=async(raw,opts={})=>{
   const u=new URL(raw);calls.push({u,opts});
   if(u.hostname==='v3-cinemeta.strem.io'&&u.pathname.startsWith('/catalog/')){
     assert.equal(opts.redirect,'manual');
     return new Response(null,{status:307,headers:{Location:badRedirect?'https://unrelated.example/catalog':'https://cinemeta-catalogs.strem.io'+u.pathname}});
   }
   if(u.hostname==='cinemeta-catalogs.strem.io'){
     if(catalogFail)return new Response('fail',{status:503});
     const type=u.pathname.includes('/series/')?'series':'movie';
     if(recentFixture&&u.pathname.includes('/year/'))return Response.json({metas:[{...row(type,'tt1111111'),released:day(-2)},{...row(type,'tt1111112'),released:day(2)},row(type,'tt1111113')]});
     return Response.json({metas:[row(type),{...row(type,'tt1234568'),adult:true},{...row(type,'tt1234569'),poster:'javascript:bad()'}]});
   }
   if(u.hostname==='v3-cinemeta.strem.io'&&u.pathname.startsWith('/meta/')){
     const type=u.pathname.includes('/series/')?'series':'movie';
     return Response.json({meta:{...row(type),videos:[episode,{...episode,id:'tt9999999:1:2'},{...episode,id:'tt1234567:1:3',episode:3,streams:[{url:'https://unrelated.example/private'}]}]}});
   }
   if(u.hostname==='api.themoviedb.org'){
     assert.equal(opts.headers.Authorization,'Bearer '+tmdb);assert.equal(opts.redirect,/^\/3\/(movie|tv)\/7$/.test(u.pathname)&&!u.searchParams.has('append_to_response')?'manual':'error');
     if(translationFails)return new Response('fail',{status:503});
     if(recentFixture&&u.pathname.startsWith('/3/discover/')){
       const type=u.pathname.endsWith('/movie')?'movie':'tv',dateField=type==='movie'?'release_date':'first_air_date';
       const filter=type==='movie'?'primary_release_date':'first_air_date';
       assert.equal(u.searchParams.get(filter+'.lte'),day(0));assert.equal(u.searchParams.get('sort_by'),filter+'.desc');
       return Response.json({total_pages:1,results:[{id:101,[dateField]:day(-4)},{id:102,[dateField]:day(-1)},{id:103,[dateField]:day(2)},{id:104,[dateField]:day(-2)}]});
     }
     if(recentFixture&&u.searchParams.get('append_to_response')==='external_ids,translations'){
       const type=u.pathname.includes('/movie/')?'movie':'tv',id=Number(u.pathname.split('/').at(-1));
       assert.notEqual(id,103);const dateField=type==='movie'?'release_date':'first_air_date';
       return Response.json({id,[dateField]:id===101?day(-4):day(-1),title:'English film',name:'English series',external_ids:{imdb_id:id===104?null:'tt'+(type==='movie'?1000000+id:2000000+id)},translations:{translations:[{iso_639_1:'sk',iso_3166_1:'SK',data:{title:'Slovenský film '+id,name:'Slovenský seriál '+id,overview:'Opis'}}]},poster_path:'/poster.jpg',genres:[{name:'Drama'}]});
     }
     if(/^\/3\/(movie|tv)\/7$/.test(u.pathname))return Response.json({id:7,title:'Synthetic film',name:'Synthetic series',release_date:'2026-01-01',first_air_date:'2026-01-01'});
     if(u.pathname==='/3/tv/7/season/1'){
       const lang=u.searchParams.get('language'),sk=lang==='sk-SK',cs=lang==='cs-CZ';
       return Response.json({season_number:1,episodes:[
         {episode_number:2,season_number:1,name:sk?'Slovenský diel':cs?'Český díl':'English title',overview:sk?'Slovenský opis':cs?'Český popis':'English overview'},
         {episode_number:3,season_number:1,name:cs?'Český druhý díl':'English second title',overview:cs?'Český druhý popis':'English second overview'},
         {episode_number:4,season_number:2,name:'Wrong season',overview:'Wrong season'}
       ]});
     }
     if(u.pathname==='/3/movie/77/external_ids')return Response.json({imdb_id:'tt1234567'});
     if(u.pathname==='/3/tv/777/external_ids')return Response.json({imdb_id:'tt1234567'});
     if(u.pathname==='/3/find/tt7777777')return Response.json({tv_episode_results:[{show_id:777,season_number:1,episode_number:2}]});
     if(u.pathname.startsWith('/3/find/'))return Response.json({movie_results:[{id:u.pathname.endsWith('9')?9:7,title:'English base',overview:'English plot'}],tv_results:[{id:7,name:'English series'}]});
     return Response.json({translations:u.pathname.includes('/9/')?[{iso_639_1:'cs',iso_3166_1:'CZ',data:{title:'Český názov'}},{iso_639_1:'en',iso_3166_1:'US',data:{title:'English'}}]:[{iso_639_1:'en',iso_3166_1:'US',data:{title:'English'}},{iso_639_1:'sk',iso_3166_1:'SK',data:{title:'Slovenský názov',overview:'Slovenský opis'}},{iso_639_1:'cs',iso_3166_1:'CZ',data:{title:'Český názov'}}]});
   }
   if(u.hostname==='fastshare.cz'&&u.searchParams.get('process')==='login')return Response.json({user:{hash:'synthetic_hash_12345'}});
   if(u.hostname==='fastshare.cz'&&u.searchParams.get('process')==='search')return Response.json({search:{file:searchRows||[
     {id:1,filename:'Testovaci.pribeh.2026.CZ.1080p.mkv',data:{value:2e9},download_url:'https://cdn.fastshare.cz/a.mkv'},
     {id:2,filename:'Testovaci.pribeh.2026.EN.2160p.mkv',data:{value:9e9},download_url:'https://cdn.fastshare.cz/b.mkv'},
     {id:3,filename:'Testovaci.pribeh.2026.CZ.titulky.2160p.mkv',data:{value:8e9},download_url:'https://cdn.fastshare.cz/c.mkv'},
     {id:4,filename:'Testovaci.pribeh.2026.CZ.sample.2160p.mkv',data:{value:10e9},download_url:'https://cdn.fastshare.cz/d.mkv'}
   ]}});
   assert.fail('Unexpected destination '+u.hostname);
 };
 const worker=makeWorker(fetcher);
 async function install(){
   const req=new Request(origin+'/api/install',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:'fixture',password:'fake-password',tmdb,autoSelect:auto,minimumQuality:minimum})});
   const response=await worker.fetch(req,env);assert.equal(response.status,200);
   return (await response.json()).manifest;
 }
 return {worker,env,calls,install,records};
}
test('private manifest has 12 Slovak movie/series shelves, public manifest remains config-only',async()=>{
 const {env,worker,install,calls}=fixture();
 const publicManifest=await (await worker.fetch(new Request(origin+'/manifest.json'),env)).json();
 assert.equal(publicManifest.catalogs.length,0);
 const manifest=await install();
 const data=await (await worker.fetch(new Request(manifest),env)).json();
 assert.equal(data.catalogs.length,12);assert.equal(data.version,'0.5.2');
 assert.equal(data.catalogs.filter(c=>c.type==='series').length,6);
 assert.ok(data.catalogs.find(c=>c.id==='kinora-search').extra.find(e=>e.name==='search').isRequired);
 assert.ok(data.resources.some(r=>r.name==='meta'));
 const original=calls.length;
 const invalid=manifest.replace(/\/a\/[^/]+\//,'/a/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/').replace('manifest.json','catalog/movie/kinora-top.json');
 assert.equal((await worker.fetch(new Request(invalid),env)).status,401);
 assert.equal(calls.length,original);
});
test('catalog maps Slovak genre, pagination, year, search and safe redirects without sending user credentials',async()=>{
 const {env,worker,install,calls}=fixture();
 const manifest=await install();
 for(const [suffix,expected] of [
   ['catalog/movie/kinora-top/genre=Kom%C3%A9die&skip=50.json','/catalog/movie/top/genre=Comedy&skip=50.json'],
   ['catalog/series/kinora-year/genre=2026.json','/catalog/series/year/genre=2026.json'],
   ['catalog/movie/kinora-rated.json','/catalog/movie/imdbRating.json'],
   ['catalog/movie/kinora-family.json','/catalog/movie/top/genre=Family.json'],
   ['catalog/series/kinora-animation.json','/catalog/series/top/genre=Animation.json'],
   ['catalog/movie/kinora-search/search=%C5%A0%C5%A5astie%20%26%20rados%C5%A5.json','/catalog/movie/top/search=%C5%A0%C5%A5astie%20%26%20rados%C5%A5.json']
 ]){
   const response=await worker.fetch(new Request(manifest.replace('manifest.json',suffix)),env);
   assert.equal(response.status,200,suffix);assert.equal(response.headers.get('Cache-Control'),'no-store, private');
   const data=await response.json();assert.equal(data.metas.length,2);
   assert.equal(data.metas[0].name,'Testovací príbeh');assert.ok(!('secret' in data.metas[0]));
   assert.ok(!('poster' in data.metas[1]));
   assert.equal(calls.at(-1).u.pathname,expected);
   assert.equal(calls.at(-1).opts.headers.Accept,'application/json');
   assert.ok(!JSON.stringify(data).includes('fake-password'));
 }
 for(const suffix of ['catalog/movie/kinora-top/genre=invalid.json','catalog/movie/kinora-top/skip=-1.json','catalog/movie/kinora-top/skip=0&skip=50.json','catalog/movie/kinora-year/genre=1800.json','catalog/movie/kinora-top/search=wrong.json']){
   assert.equal((await worker.fetch(new Request(manifest.replace('manifest.json',suffix)),env)).status,400,suffix);
 }
 const n=calls.length;
 const empty=await worker.fetch(new Request(manifest.replace('manifest.json','catalog/movie/kinora-search.json')),env);
 assert.deepEqual(await empty.json(),{metas:[]});assert.equal(calls.length,n);
});
test('series metadata retains valid episodes and excludes foreign ids and playback data',async()=>{
 const {env,worker,install}=fixture();
 const manifest=await install();
 const response=await worker.fetch(new Request(manifest.replace('manifest.json','meta/series/tt1234567.json')),env);
 assert.equal(response.status,200);
 const data=await response.json();assert.deepEqual(data.meta.videos.map(x=>x.id),['tt1234567:1:2','tt1234567:1:3']);
 assert.ok(!JSON.stringify(data).includes('unrelated.example'));
});
test('catalog outage and rejected redirect are errors, never fake empty results or account leaks',async()=>{
 for(const options of [{catalogFail:true},{badRedirect:true}]){
   const {env,worker,install,calls}=fixture(options);const manifest=await install();
   const r=await worker.fetch(new Request(manifest.replace('manifest.json','catalog/movie/kinora-top.json')),env);
   assert.equal(r.status,502);assert.equal((await r.json()).code,'CATALOG_LOOKUP');
   assert.ok(!calls.some(c=>c.u.hostname==='unrelated.example'));
 }
});
test('preferred exact FastShare result is single-click candidate, not subtitle-only or sample',async()=>{
 const {env,worker,install}=fixture();const manifest=await install();
 const r=await worker.fetch(new Request(manifest.replace('manifest.json','stream/movie/tt1234567.json')),env);
 assert.equal(r.status,200);const data=await r.json();assert.equal(data.streams.length,1);
 assert.equal(data.streams[0].url,'https://cdn.fastshare.cz/a.mkv');
});
test('manual setting preserves more sources; minimum quality applies; no confident preferred source preserves list',async()=>{
 for(const options of [{auto:false},{minimum:'4k'}]){
   const {env,worker,install}=fixture(options);const manifest=await install();
   const r=await worker.fetch(new Request(manifest.replace('manifest.json','stream/movie/tt1234567.json')),env);
   assert.equal(r.status,200);const data=await r.json();assert.ok(data.streams.length>=2);
   if(options.minimum)assert.ok(data.streams.every(x=>!x.title.includes('1080p')));
 }
});
test('portable HTTP server entrypoint uses configured canonical manifest and real request routing',async()=>{
 const fx=fixture();const dir=await mkdtemp(join(tmpdir(),'kinora-catalog-'));
 const srv=await startServer({worker:{fetch:(request)=>fx.worker.fetch(request,fx.env)},directory:dir,port:0,publicUrl:origin});
 try{
   const url='http://127.0.0.1:'+srv.address().port;
   const installed=await fetch(url+'/api/install',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:'fixture',password:'fake-password'})});
   assert.equal(installed.status,200);
   const privatePath=new URL((await installed.json()).manifest).pathname;
   const actual=await fetch(url+privatePath.replace('manifest.json','catalog/movie/kinora-top.json'));
   assert.equal(actual.status,200);assert.equal((await actual.json()).metas.length,2);
 }finally{await new Promise(r=>srv.close(r));await rm(dir,{recursive:true,force:true});}
});

test('private catalog localizes SK then CZ, keeps IMDb IDs and detail, never exposes credential',async()=>{
 const {worker,env,install}=fixture({tmdb:'translation-fixture'});
 const manifest=await install();
 const data=await (await worker.fetch(new Request(manifest.replace('manifest.json','catalog/movie/kinora-top.json')),env)).json();
 assert.deepEqual(data.metas.map(m=>[m.id,m.name]),[['tt1234567','Slovenský názov'],['tt1234569','Český názov']]);
 assert.equal(data.metas[0].description,'Slovenský opis');assert.ok(!JSON.stringify(data).includes('translation-fixture'));
 const detail=await (await worker.fetch(new Request(manifest.replace('manifest.json','meta/movie/tt1234567.json')),env)).json();
 assert.equal(detail.meta.name,'Slovenský názov');
});

test('Streamlet opt-in retains manual list and prefers smaller files without changing normal response',async()=>{
 const {worker,env,install}=fixture();const manifest=await install();
 const suffix='stream/movie/tt1234567.json';
 const standard=await(await worker.fetch(new Request(manifest.replace('manifest.json',suffix)),env)).json();
 const special=await(await worker.fetch(new Request(manifest.replace('/a/','/s/').replace('manifest.json',suffix)),env)).json();
 assert.equal(standard.streams.length,1);assert.equal(standard.streams[0].url,'https://cdn.fastshare.cz/a.mkv');
 assert.ok(special.streams.length>1);assert.ok(special.streams[0].url.startsWith('https://cdn.fastshare.cz/a.mkv|Cookie=FASTSHARE%3D'));
 assert.equal(special.streams[0].behaviorHints.proxyHeaders.request.Cookie,'FASTSHARE=synthetic_hash_12345');
 assert.equal((await worker.fetch(new Request(manifest.replace('/a/','/s/')),env)).status,200);
});

test('native Streamlet module uses one private configuration, catalogue, exact selection and sealed links',async()=>{
 const {worker,env,install,calls}=fixture({searchRows:[
   {id:11,filename:'Testovaci.pribeh.2026.CZ.1080p.mkv',data:{value:5e9},download_url:'https://cdn.fastshare.cz/big.mkv'},
   {id:12,filename:'Testovaci.pribeh.2026.CZ.720p.mp4',data:{value:1e9},download_url:'https://cdn.fastshare.cz/small.mp4'},
   {id:13,filename:'Testovaci.pribeh.2026.CZ.1080p.mp4',data:{value:9e8},download_url:'https://different.example/fake.mp4'}
 ]});
 const manifest=await install();const native=manifest.replace('/a/','/n/').replace('manifest.json','module.json');
 const def=await(await worker.fetch(new Request(native),env)).json();assert.deepEqual(def.type,['catalogues','details','stream']);
 assert.equal(def.version,'1.0.9');
 assert.match(def.description,/online aktualizácie/);
 // Streamlet updates custom modules via the private repository URL.
 assert.equal(def.repository,native);
 const refreshed=await worker.fetch(new Request(def.repository),env);
 assert.equal(refreshed.status,200);assert.equal(refreshed.headers.get('Cache-Control'),'no-store, private');
 assert.deepEqual(await refreshed.json(),def);
 const alternate=(await install()).replace('/a/','/n/').replace('manifest.json','module.json');
 const otherModule=await(await worker.fetch(new Request(alternate),env)).json();
 assert.equal(otherModule.id,def.id);assert.equal(otherModule.repository,alternate);
 assert.notEqual(otherModule.repository,def.repository);
 assert.equal((await worker.fetch(new Request(def.repository.replace(/\/n\/[^/]+\//,'/n/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/')),env)).status,401);
 const publicManifest=await(await worker.fetch(new Request(origin+'/manifest.json'),env)).json();
 assert.equal(publicManifest.repository,undefined);assert.equal(publicManifest.version,'0.5.2');
 const shelves=def.api.filter(e=>e.type.startsWith('catalogue_'));
 assert.equal(shelves.length,new Set(shelves.map(e=>e.type)).size);
 assert.equal(shelves.length,new Set(shelves.map(e=>e.name)).size);
 assert.deepEqual(shelves.filter(e=>e.isHome).map(e=>e.type),['catalogue_movies_top','catalogue_movies_news','catalogue_series_top','catalogue_series_news']);
 for(const [type,expected] of [['catalogue_movies_genre_western','/catalog/movie/top/genre=Western.json'],['catalogue_movies_genre_comedy','/catalog/movie/top/genre=Comedy.json'],['catalogue_series_genre_game_show','/catalog/series/top/genre=Game-Show.json'],['catalogue_movies_top','/catalog/movie/top.json']]){
   const endpoint=shelves.find(e=>e.type===type);assert.ok(endpoint,type);
   const response=await worker.fetch(new Request(def.baseUrl+endpoint.url.replace('{page(0,50)}','0')),env);
   assert.equal(response.status,200);assert.equal(calls.at(-1).u.pathname,expected);
 }
 assert.deepEqual(def.api.filter(e=>e.type==='stream_search').map(e=>[e.name,e.mediaType,e.url]),[['search','movie','/stream/movie/{id}.json'],['search','series','/stream/series/{id}:{seasonNumber}:{episodeNumber}.json']]);
 assert.ok(def.api.some(e=>e.type==='stream_search_external'&&e.name==='search_external'&&e.mediaType==='movie'));
 assert.ok(def.api.some(e=>e.type==='link'&&e.name==='link'&&e.url==='/native-link/{id}.json'));
 assert.ok(!JSON.stringify(def).includes('fake-password'));assert.equal(def.auth,undefined);
 const shelf=await(await worker.fetch(new Request(def.baseUrl+'/native-catalog/movie/kinora-top?skip=0'),env)).json();
 assert.equal(shelf.metas[0].id,'tt1234567');
 const result=await(await worker.fetch(new Request(def.baseUrl+'/stream/movie/tt1234567.json'),env)).json();
 assert.equal(result.streams.length,2);assert.equal(result.streams[0].sizeBytes,1e9);
 assert.ok(!JSON.stringify(result).includes('FASTSHARE=')&&!JSON.stringify(result).includes('cdn.fastshare.cz'));
 const link=await(await worker.fetch(new Request(def.baseUrl+'/native-link/'+result.streams[0].id+'.json'),env)).json();
 assert.equal(link.link,'https://cdn.fastshare.cz/small.mp4|Cookie=FASTSHARE%3Dsynthetic_hash_12345');
 const other=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 assert.equal((await worker.fetch(new Request(other+'/native-link/'+result.streams[0].id+'.json'),env)).status,502);
 assert.equal((await worker.fetch(new Request(def.baseUrl+'/native-link/forged.json'),env)).status,502);
 const episodeEndpoint=def.api.find(e=>e.type==='series_episodes_detail');
 const epUrl=episodeEndpoint.url.replace('{series_id}','tt1234567').replace('{season_number}','1');
 assert.equal(epUrl,'/native-episodes/tt1234567/1.json');
 const eps=await(await worker.fetch(new Request(def.baseUrl+epUrl),env)).json();
 const mapped=eps.episodes.map(row=>Object.fromEntries(Object.entries(episodeEndpoint.response.episodeMapping).map(([out,src])=>[out,row[src]])));
 assert.deepEqual(mapped.map(e=>[e.id,e.showId,e.seasonNumber,e.episodeNumber,e.name]),[['tt1234567:1:2','tt1234567',1,2,'Testovacia epizóda'],['tt1234567:1:3','tt1234567',1,3,'Testovacia epizóda']]);
 for(const kind of ['movie','series']){
   const search=def.api.find(e=>e.type===(kind==='movie'?'search_movies':'search_series'));
   assert.ok(search.name);
   const requestUrl=search.url.replace('{query}',encodeURIComponent('Testovací príbeh')).replace('{page(0,50)}','0');
   const result=await worker.fetch(new Request(def.baseUrl+requestUrl),env);
   assert.equal(result.status,200);
   assert.equal((await result.json()).metas[0].id,'tt1234567');
   assert.match(calls.at(-1).u.pathname,/search=Testovac/);
 }
 assert.deepEqual(eps.episodes.map(e=>e.id),['tt1234567:1:2','tt1234567:1:3']);
 const normal=await(await worker.fetch(new Request(manifest.replace('manifest.json','stream/movie/tt1234567.json')),env)).json();
 assert.equal(normal.streams[0].url,'https://cdn.fastshare.cz/big.mkv');
});

test('native Novinky uses real premiere dates, separate film/series IDs, excludes future and missing IMDb ids',async()=>{
 const {worker,env,install,calls}=fixture({tmdb:'news-fixture',recentFixture:true});
 const native=(await install()).replace('/a/','/n/').replace('manifest.json','module.json');
 const def=await(await worker.fetch(new Request(native),env)).json();
 for(const [kind,plural,prefix] of [['movie','movies',1000000],['series','series',2000000]]){
   const endpoint=def.api.find(e=>e.type==='catalogue_'+plural+'_news');assert.ok(endpoint);assert.equal(endpoint.isHome,true);
   assert.equal(endpoint.mediaType,kind);assert.equal(endpoint.response.mapping.releaseDate,'released');
   const route=def.baseUrl+endpoint.url.replace('{page(0,20)}','0');
   const response=await worker.fetch(new Request(route),env);assert.equal(response.status,200);const data=await response.json();
   assert.deepEqual(data.metas.map(x=>[x.id,x.released]),[['tt'+(prefix+102),day(-1)],['tt'+(prefix+101),day(-4)]]);
   assert.ok(data.metas.every(x=>x.name.startsWith(kind==='movie'?'Slovenský film':'Slovenský seriál')&&x.releaseInfo===x.released.slice(0,4)));
   assert.ok(!JSON.stringify(data).includes('news-fixture'));
   const more=await(await worker.fetch(new Request(route.replace('skip=0','skip=20')),env)).json();assert.deepEqual(more.metas,[]);
 }
 const bad=await worker.fetch(new Request(def.baseUrl+'/native-catalog/movie/kinora-news?skip=-1'),env);assert.equal(bad.status,502);
});
test('news without a TMDB credential returns only explicitly dated prior releases, never a bare year or upcoming entry',async()=>{
 const {worker,env,install}=fixture({recentFixture:true});
 const base=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 const data=await(await worker.fetch(new Request(base+'/native-catalog/movie/kinora-news?skip=0'),env)).json();
 assert.deepEqual(data.metas.map(x=>[x.id,x.released]),[['tt1111111',day(-2)]]);
});

test('native external catalogue identity adapter uses exact IDs, rejects missing/conflicting episodes and keeps normal protocol',async()=>{
 const {env,worker,install,calls}=fixture({searchRows:[]});
 const native=(await install()).replace('/a/','/n/').replace('manifest.json','module.json');
 const def=await(await worker.fetch(new Request(native),env)).json();
 const series=def.api.find(e=>e.type==='stream_search_external'&&e.mediaType==='series');
 assert.ok(series&&series.name==='search_external');
 const start=calls.length;
 for(const suffix of ['?imdb=tt1234567','?imdb=tt1234567&season=1&season_alt=2&episode=2','?id=tt1234567:1:0','?id=tt1234567:1:2&episode=3']){
   const r=await worker.fetch(new Request(def.baseUrl+'/native-external/series'+suffix),env);
   assert.equal(r.status,200);assert.deepEqual(await r.json(),{streams:[]});
 }
 assert.equal(calls.length,start);
 const url=def.baseUrl+'/native-external/series?id=tt1234567:1:2&season=1&episode=2';
 const r=await worker.fetch(new Request(url),env);
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{streams:[]});
 assert.ok(calls.slice(start).some(c=>c.u.pathname.includes('/meta/series/tt1234567.json')));
 const pub=await(await worker.fetch(new Request(origin+'/manifest.json'),env)).json();assert.equal(pub.version,'0.5.2');
});

test('native external metadata resolution supports TMDB-only movie and exact IMDb episode, rejects a conflicting episode',async()=>{
 const {env,worker,install,calls}=fixture({tmdb:'metadata-fixture',searchRows:[]});
 const base=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 for(const [suffix,metadataPath] of [['movie?imdb=null&tmdb=77','/3/movie/77/external_ids'],['series?imdb=tt7777777','/3/tv/777/external_ids']]){
   const start=calls.length;
   const response=await worker.fetch(new Request(base+'/native-external/'+suffix),env);
   assert.equal(response.status,200);assert.deepEqual(await response.json(),{streams:[]}); // fixture does not supply any playable media
   assert.ok(calls.slice(start).some(c=>c.u.pathname===metadataPath));
   assert.ok(calls.slice(start).some(c=>c.u.pathname==='/3/find/tt1234567'));
 }
 const start=calls.length;
 const r=await worker.fetch(new Request(base+'/native-external/series?imdb=tt7777777&season=1&episode=3'),env);
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{streams:[]});
 assert.ok(!calls.slice(start).some(c=>c.u.hostname==='fastshare.cz'));
});

test('native Streamlet TV provides the series ID and episode numbers separately',async()=>{
 const {env,worker,install,calls}=fixture({searchRows:[]});
 const base=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 const def=await(await worker.fetch(new Request(base+'/module.json'),env)).json();
 const route=def.api.find(e=>e.type==='stream_search'&&e.mediaType==='series');
 // Observed on an isolated Philips TV using a fictional title: id=show, seasonNumber=1, episodeNumber=2.
 const path=route.url.replace('{id}','tt1234567').replace('{seasonNumber}','1').replace('{episodeNumber}','2');
 assert.equal(path,'/stream/series/tt1234567:1:2.json');
 const r=await worker.fetch(new Request(base+path),env);
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{streams:[]});
 assert.ok(calls.some(c=>c.u.hostname==='fastshare.cz'&&c.u.searchParams.get('process')==='search'&&c.u.searchParams.get('term').endsWith('S01E02')));
 assert.equal((await worker.fetch(new Request(base+'/stream/series/tt1234567.json'),env)).status,400);
});

test('native episode names and descriptions prefer SK, then CZ, then EN and cache the public season data',async()=>{
 const {env,worker,install,calls}=fixture({tmdb:'episode-fixture'});
 const base=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 // Client loads the series detail first, then its season.
 const detail=await worker.fetch(new Request(base+'/meta/series/tt1234567.json'),env);
 assert.equal(detail.status,200);
 const start=calls.length;
 const url=base+'/native-episodes/tt1234567/1.json';
 const res=await worker.fetch(new Request(url),env);
 assert.equal(res.status,200);const data=await res.json();
 assert.deepEqual(data.episodes.map(e=>[e.id,e.name,e.overview]),[['tt1234567:1:2','Slovenský diel','Slovenský opis'],['tt1234567:1:3','Český druhý díl','Český druhý popis']]);
 assert.equal(calls.slice(start).filter(c=>c.u.hostname==='v3-cinemeta.strem.io').length,0);
 const repeated=await(await worker.fetch(new Request(url),env)).json();assert.deepEqual(repeated,data);
 assert.equal(calls.slice(start).filter(c=>c.u.pathname==='/3/tv/7/season/1').length,3);
});
test('native episode list stays available when translations fail',async()=>{
 const {env,worker,install}=fixture({tmdb:'episode-outage-fixture',translationFails:true});
 const base=(await install()).replace('/a/','/n/').replace('/manifest.json','');
 const r=await worker.fetch(new Request(base+'/native-episodes/tt1234567/1.json'),env);
 assert.equal(r.status,200);const data=await r.json();
 assert.deepEqual(data.episodes.map(e=>e.id),['tt1234567:1:2','tt1234567:1:3']);
 assert.ok(data.episodes.every(e=>e.name==='Testovacia epizóda'));
});

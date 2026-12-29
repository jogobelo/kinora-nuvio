// HTTP addon protocol. Account records are encrypted in the owner's KV namespace.
function addonManifest(configured) {
  return {id:'sk.kinora.fastshare.http', version:'0.5.2', name:'Kinora',
    description:'Osobný katalóg filmov a seriálov. FastShare pre Stremio, Nuvio a Streamlet. Dostupnosť zdrojov sa overuje až pri výbere titulu.',
    resources:[{name:'stream',types:['movie','series'],idPrefixes:['tt','tmdb:']},...(configured?[{name:'catalog',types:['movie','series']},{name:'meta',types:['movie','series'],idPrefixes:['tt']}]:[])],
    types:['movie','series'], catalogs:configured?privateCatalogs():[],
    behaviorHints:{configurable:true,configurationRequired:!configured}};
}
async function readAccount(token, env, h) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) throw h.fail('INPUT');
  const ciphertext = await h.kv(env).get('a:' + token);
  if (!ciphertext) return null;
  try {
    const bytes = h.unb64(ciphertext);
    const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:new TextEncoder().encode('kinora-v1')}, await h.key(env), bytes.slice(12));
    const account = JSON.parse(new TextDecoder().decode(plain));
    if (account.kind !== 'http-account') return null;
    return account;
  } catch { return null; }
}
async function addonMetadata(id, type, account, fetcher) {
  if (/^tmdb:\d+$/.test(id)) return id.slice(5);
  if (!/^tt\d+$/.test(id)) throw Error('id');
  if (account.tmdb) {
    const key = account.tmdb;
    const u = new URL('https://api.themoviedb.org/3/find/' + id);
    u.searchParams.set('external_source','imdb_id');
    const headers = {};
    if (/^[a-f0-9]{32}$/i.test(key)) u.searchParams.set('api_key',key);
    else headers.Authorization = 'Bearer ' + key;
    const response = await fetcher(u.toString(),{headers,redirect:'error',signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw Error('metadata');
    const data = await response.json();
    const match = (type === 'movie' ? data.movie_results : data.tv_results)?.[0];
    if (!Number.isInteger(match?.id)) throw Error('metadata');
    return String(match.id);
  }
  // Cinemeta fallback supports IMDb IDs without a personal TMDB key.
  const meta = (await cinemetaJson('meta/' + type + '/' + id + '.json',fetcher)).meta;
  if (!meta?.name) throw Error('metadata');
  return {id:1,title:meta.name,name:meta.name,original_title:meta.name,
    release_date:String(meta.releaseInfo || '').slice(0,4) + '-01-01',first_air_date:String(meta.releaseInfo || '').slice(0,4) + '-01-01'};
}
// Streamlet native JSON module. The private configuration uses the same opaque
// installation token; no second account login or password in the module file.
function streamletModule(origin,token){
  const baseUrl=origin+'/n/'+token;
  const api=[];
  const catalogMapping={id:'id',title:'name',poster:'poster',rating:'imdbRating',releaseDate:'releaseInfo',genres:'genres'};
  const detailMapping={id:'meta.id',imdbId:'meta.id',title:'meta.name',overview:'meta.description',posterPath:'meta.poster',backdropPath:'meta.background',rating:'meta.imdbRating',runtime:'meta.runtime',releaseDate:'meta.releaseInfo',firstAirDate:'meta.releaseInfo',numberOfSeasons:'meta.numberOfSeasons',numberOfEpisodes:'meta.numberOfEpisodes',genres:'meta.genres'};
  for(const kind of ['movie','series']){
    const plural=kind==='movie'?'movies':'series';
    const prefix=kind==='movie'?'Filmy':'Seriály';
    for(const [section,label] of [['top','Populárne'],['news','Novinky'],['rated','Najlepšie hodnotené'],['year','Aktuálny rok'],['family','Rodinné'],['animation','Animované']]){
      api.push({name:prefix+' · '+label,type:'catalogue_'+plural+'_'+section,mediaType:kind,isHome:section==='top'||section==='news',method:'GET',url:'/native-catalog/'+kind+'/kinora-'+section+'?skip={page(0,'+(section==='news'?20:50)+')}',response:{itemsKey:'metas',mapping:section==='news'?{...catalogMapping,releaseDate:'released'}:catalogMapping}});
    }
    // Streamlet indexes shelves by endpoint type, not by the visible label.
    for(const [label,genre] of Object.entries(genresFor(kind))){
      if(['Family','Animation'].includes(genre))continue; // already separate shelves above
      const genreId=genre.toLowerCase().replace(/[^a-z0-9]+/g,'_');
      api.push({name:prefix+' · '+label,type:'catalogue_'+plural+'_genre_'+genreId,mediaType:kind,method:'GET',url:'/native-catalog/'+kind+'/kinora-top?genre='+encodeURIComponent(label)+'&skip={page(0,50)}',response:{itemsKey:'metas',mapping:catalogMapping}});
    }
    api.push({name:kind==='movie'?'{searchMovies}':'{searchSeries}',type:'search_'+plural,mediaType:kind,method:'GET',url:'/native-catalog/'+kind+'/kinora-search?search={query}&skip={page(0,50)}',response:{itemsKey:'metas',mapping:catalogMapping}});
    api.push({type:kind==='movie'?'movie_detail':'series_detail',mediaType:kind,method:'GET',url:'/meta/'+kind+'/{id}.json',response:{mapping:detailMapping}});
    const mapping={id:'id',name:'name',title:'title',size:'sizeBytes',info:'info'};
    api.push({name:'search',type:'stream_search',mediaType:kind,method:'GET',url:kind==='series'?'/stream/series/{id}:{seasonNumber}:{episodeNumber}.json':'/stream/movie/{id}.json',response:{itemsKey:'streams',mapping}});
    if(kind==='movie')api.push({name:'search_external',type:'stream_search_external',mediaType:kind,method:'GET',url:'/native-external/movie?imdb={imdbId}&tmdb={tmdbId}',response:{itemsKey:'streams',mapping}});
    else api.push({name:'search_external',type:'stream_search_external',mediaType:kind,method:'GET',url:'/native-external/series?imdb={imdbId}&id={id}&show={seriesId}&show_alt={series_id}&season={season}&episode={episode}&season_alt={seasonNumber}&episode_alt={episodeNumber}&season_legacy={season_number}&episode_legacy={episode_number}',response:{itemsKey:'streams',mapping}});
  }
  // The installed Streamlet TV client uses the same episode contract as its official TMDB module.
  const episodeMapping={id:'id',showId:'show_id',seasonNumber:'season_number',episodeNumber:'episode_number',name:'name',overview:'overview',airDate:'air_date',stillPath:'still_path'};
  api.push({type:'series_episodes_detail',mediaType:'series',method:'GET',url:'/native-episodes/{series_id}/{season_number}.json',responseFormat:'json',response:{itemsKey:'episodes',episodeMapping,mapping:episodeMapping}});
  api.push({name:'link',type:'link',method:'GET',url:'/native-link/{id}.json',response:{mapping:{link:'link'}}});
  return {id:'sk.kinora.native',name:'KINORA',description:'Kinora pre Streamlet. Slovenský a český katalóg, jeden účet FastShare, natívne odkazy a online aktualizácie.',author:'KINORA',version:'1.0.8',repository:baseUrl+'/module.json',website:origin+'/configure',media:['movies','series'],type:['catalogues','details','stream'],responseFormat:'json',contentType:'video',baseUrl,api};
}
// Strict identity adapter for external catalogs. Never choose by a partial title
// or relax provider filters. Absent or contradictory episode identities fail closed.
async function externalCatalogId(kind,params,credential,fetcher){
  const value=key=>params.get(key)||'';
  const imdb=value('imdb');
  const imdbOk=id=>/^tt\d{1,12}$/.test(id);
  const numberOk=id=>/^\d{1,10}$/.test(id)&&Number(id)>0;
  const tmdb=async(path,query={})=>tmdbCatalogJson(path,query,credential,fetcher,AbortSignal.timeout(6000));
  if(kind==='movie'){
    if(imdbOk(imdb))return imdb;
    if(credential&&numberOk(value('tmdb'))){
      const ids=await tmdb('movie/'+value('tmdb')+'/external_ids');
      if(imdbOk(ids.imdb_id))return ids.imdb_id;
    }
    return null;
  }
  const exact=value('id').match(/^(tt\d{1,12}):(\d{1,4}):(\d{1,4})$/);
  const numbers=(keys,allowZero)=>{
    const matches=keys.map(value).filter(x=>/^\d{1,4}$/.test(x)).map(Number);
    if(new Set(matches).size>1||matches.some(x=>x<(allowZero?0:1)))throw Error('conflicting episode');
    return matches[0];
  };
  let season=numbers(['season','season_alt','season_legacy'],true),episode=numbers(['episode','episode_alt','episode_legacy'],false);
  if(exact){
    if(Number(exact[3])<1||(season!==undefined&&season!==Number(exact[2]))||(episode!==undefined&&episode!==Number(exact[3])))return null;
    return exact[1]+':'+Number(exact[2])+':'+Number(exact[3]);
  }
  const shows=[value('show'),value('show_alt')].filter(imdbOk);
  if(new Set(shows).size>1)return null;
  let parent=shows[0];
  if(!parent&&imdbOk(imdb)&&season!==undefined&&episode!==undefined){
    try{
      const data=await getPrivateMeta('series',imdb,fetcher);
      if(data.meta.videos?.some(e=>e.season===season&&e.episode===episode))parent=imdb;
    }catch{}
  }
  if(!parent&&credential&&imdbOk(imdb)){
    const found=await tmdb('find/'+imdb,{external_source:'imdb_id'});
    const ep=found.tv_episode_results?.length===1?found.tv_episode_results[0]:null;
    if(ep&&Number.isInteger(ep.show_id)&&Number.isInteger(ep.season_number)&&Number.isInteger(ep.episode_number)&&ep.episode_number>0){
      if((season!==undefined&&season!==ep.season_number)||(episode!==undefined&&episode!==ep.episode_number))return null;
      season=ep.season_number;episode=ep.episode_number;
      const ids=await tmdb('tv/'+ep.show_id+'/external_ids');
      if(imdbOk(ids.imdb_id))parent=ids.imdb_id;
    }
    else if(found.tv_results?.length===1)parent=imdb;
  }
  if(!parent&&credential&&season!==undefined&&episode!==undefined){
    const show=[value('show'),value('show_alt')].find(numberOk);
    if(show){const ids=await tmdb('tv/'+show+'/external_ids');if(imdbOk(ids.imdb_id))parent=ids.imdb_id;}
  }
  if(!parent||season===undefined||episode===undefined)return null;
  return parent+':'+season+':'+episode;
}
function validNativeLink(url,cookie){
  try{const u=new URL(url);return /^https:\/\//.test(url)&&url.length<4096&&!/[|\r\n]/.test(url)&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&/^(?:[a-z0-9-]+\.)*fastshare\.(?:cz|cloud)$/i.test(u.hostname)&&/^FASTSHARE=[A-Za-z0-9._~-]{8,512}$/.test(cookie);}catch{return false;}
}
async function openNativeLink(handle,token,env,h){
  const bytes=h.unb64(handle);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:new TextEncoder().encode('kinora-v1')},await h.key(env),bytes.slice(12));
  const d=JSON.parse(new TextDecoder().decode(plain));
  if(d.kind!=='native-stream'||d.account!==token||!Number.isFinite(d.exp)||d.exp<Date.now()/1000||!validNativeLink(d.url,d.cookie))throw Error('expired');
  return d.url+'|Cookie='+encodeURIComponent(d.cookie);
}
export async function handleAddon(request, env, fetcher, h) {
  const url = new URL(request.url);
  const streamlet=url.pathname.startsWith('/s/');
  const native=url.pathname.startsWith('/n/');
  if (url.pathname === '/connectivity' && request.method === 'GET') {
    const hosts = ['fastshare.cz','fastshare.cloud'];
    const checks = await Promise.all(hosts.map(async host => {
      try {
        const r = await fetcher('https://' + host + '/api/api_kodi.php?process=search&pagination=1&term=Matrix&adult=0',{redirect:'manual',signal:AbortSignal.timeout(12000),headers:{Accept:'application/json'}});
        const text = r.ok ? '' : (await r.text()).slice(0,16000);
        const edgeCode = text.match(/(?:error(?: code)?[:\s]+|<span[^>]*>)(1\d{3})(?:<|\s)/i)?.[1] || null;
        return {host,status:r.status,ready:r.ok,contentType:r.headers.get('Content-Type'),
          challenge:r.headers.get('cf-mitigated')==='challenge',edgeCode,
          cloudflarePage:/cloudflare/i.test(text),
          title:(text.match(/<title[^>]*>([^<]{0,120})<\/title>/i)?.[1] || '').replace(/[\r\n]/g,' ')};
      } catch {return {host,status:null,ready:false};}
    }));
    return h.json({checks,ready:checks.some(check=>check.ready)});
  }
  if (request.method === 'OPTIONS') return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store'}});
  if (url.pathname === '/manifest.json' && ['GET','HEAD'].includes(request.method)) return h.json(addonManifest(false),200,request.method==='HEAD');
  const externalRoute=url.pathname.match(/^\/n\/([A-Za-z0-9_-]+)\/native-external\/(movie|series)$/);
  if(externalRoute){
    if(!['GET','HEAD'].includes(request.method))return h.json({error:'Nepovolená metóda.'},405);
    const token=externalRoute[1],account=await readAccount(token,env,h);
    if(!account)return h.json({error:'Konfigurácia neexistuje.'},401);
    const head=request.method==='HEAD',kind=externalRoute[2];
    let id;
    try{id=await externalCatalogId(kind,url.searchParams,account.tmdb||env.TMDB_API_KEY||'',fetcher);}catch{return h.json({streams:[]},200,head);}
    if(!id)return h.json({streams:[]},200,head);
    const target=new URL('/n/'+token+'/stream/'+kind+'/'+id+'.json',url.origin);
    return handleAddon(new Request(target,{method:request.method}),env,fetcher,h);
  }
  const nativeRoute=url.pathname.match(/^\/n\/([A-Za-z0-9_-]+)\/(module\.json|native-catalog\/(movie|series)\/(kinora-[a-z]+)|native-episodes\/(tt\d{1,12})\/(\d{1,4})\.json|native-link\/([A-Za-z0-9_-]+)\.json)$/);
  if(nativeRoute){
    if(!['GET','HEAD'].includes(request.method))return h.json({error:'Nepovolená metóda.'},405);
    const token=nativeRoute[1], account=await readAccount(token,env,h);
    if(!account)return h.json({error:'Konfigurácia neexistuje.'},401);
    const head=request.method==='HEAD';
    if(nativeRoute[2]==='module.json')return h.json(streamletModule(url.origin,token),200,head);
    const credential=account.tmdb||env.TMDB_API_KEY||'';
    try{
      if(nativeRoute[3])return h.json(await getPrivateCatalog(nativeRoute[3],nativeRoute[4],url.searchParams.toString(),fetcher,credential),200,head);
      if(nativeRoute[5]){
        const {meta}=await getPrivateMeta('series',nativeRoute[5],fetcher,credential);
        return h.json({episodes:(meta.videos||[]).filter(ep=>ep.season===Number(nativeRoute[6])).map(ep=>({...ep,showId:meta.id,show_id:meta.id,season_number:ep.season,episode_number:ep.episode,name:ep.title,air_date:ep.released,still_path:ep.thumbnail}))},200,head);
      }
      if(nativeRoute[7])return h.json({link:await openNativeLink(nativeRoute[7],token,env,h)},200,head);
    }catch{return h.json({error:'Odkaz alebo údaje nie sú dostupné. Znovu otvor titul.'},502,head);}
  }
  // Only private configurations expose shelves; the old public manifest
  // stays a configuration entry point.
  const catalogMatch=url.pathname.match(/^\/(?:a|s|n)\/([A-Za-z0-9_-]+)\/catalog\/(movie|series)\/(kinora-[a-z]+)(?:\/([^/]+))?\.json$/);
  const metaMatch=url.pathname.match(/^\/(?:a|s|n)\/([A-Za-z0-9_-]+)\/meta\/(movie|series)\/(tt\d{1,12})\.json$/);
  if(catalogMatch||metaMatch){
    if(!['GET','HEAD'].includes(request.method))return h.json({error:'Nepovolená metóda.'},405);
    const match=catalogMatch||metaMatch;
    const catalogAccount=await readAccount(match[1],env,h);
    if(!catalogAccount)return h.json({error:'Konfigurácia neexistuje.'},401,request.method==='HEAD');
    if(catalogMatch){
      try{catalogParams(match[2],match[3],match[4]||'');}catch{return h.json({error:'Neplatný filter katalógu.'},400,request.method==='HEAD');}
    }
    try{
      const translationKey=catalogAccount.tmdb||env.TMDB_API_KEY||'';
      const data=catalogMatch?await getPrivateCatalog(match[2],match[3],match[4]||'',fetcher,translationKey):await getPrivateMeta(match[2],match[3],fetcher,translationKey);
      return h.json(data,200,request.method==='HEAD');
    }catch{return h.json({error:'Metadata katalógu momentálne nie sú dostupné. Skús neskôr.',code:'CATALOG_LOOKUP'},502,request.method==='HEAD');}
  }
  const match = url.pathname.match(/^\/(?:a|s|n)\/([A-Za-z0-9_-]+)\/(manifest\.json|configure|stream\/(movie|series)\/([^/]+)\.json)$/);
  if (url.pathname !== '/api/install' && !match) return null;
  if (url.pathname === '/api/install') {
    if (request.method !== 'POST') return h.json({error:'Nepovolená metóda.'},405);
    if (request.headers.get('Origin') !== url.origin || !request.headers.get('Content-Type')?.startsWith('application/json')) return h.json({error:'Neplatná požiadavka.'},403);
    const raw = await request.text();
    if (raw.length>10000) throw h.fail('INPUT');
    let body; try { body=JSON.parse(raw); } catch {throw h.fail('INPUT');}
    // Validate before persisting. A failed login must never produce an install URL.
    const verified = await h.login(body,env,fetcher);
    const account={kind:'http-account',username:body.username.trim(),password:body.password,
      tmdb:verified.tmdb,language:verified.language,sort:verified.sort,autoSelect:body.autoSelect===true||body.autoSelect==='true',minimumQuality:['1080','4k'].includes(body.minimumQuality)?body.minimumQuality:'all'};
    const token= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    // No expiration: installation remains valid until explicitly revoked/deleted.
    await h.kv(env).put('a:'+token,await h.seal(account,env));
    return h.json({manifest:url.origin+'/a/'+token+'/manifest.json',streamletManifest:url.origin+'/n/'+token+'/module.json'});
  }
  if (!['GET','HEAD'].includes(request.method)) return h.json({error:'Nepovolená metóda.'},405);
  if (match[2] === 'configure') return new Response(null,{status:302,headers:{Location:url.origin+'/configure','Referrer-Policy':'no-referrer','Cache-Control':'no-store'}});
  const account=await readAccount(match[1],env,h);
  if (!account) return h.json({error:'Konfigurácia neexistuje. Otvor /configure a nastav účet.'},401);
  if(match[2]==='manifest.json') return h.json(addonManifest(true),200,request.method==='HEAD');
  let rawId; try {rawId=decodeURIComponent(match[4]);}catch {return h.json({error:'Neplatné ID.'},400);}
  const type=match[3];
  const parsed=rawId.match(/^(tt\d+|tmdb:\d+)(?::(\d+):(\d+))?$/);
  if(!parsed || (type==='series' && (!parsed[2] || !parsed[3])) || (type==='movie' && parsed[2])) return h.json({error:'Neplatné ID alebo číslo epizódy.'},400);
  let upstreamFailure=null;
  try {
    const meta=await addonMetadata(parsed[1],type,account,fetcher);
    const tmdbId=typeof meta==='string'?meta:'1';
    const providerFetch=async (raw, options={})=>{
      const target=new URL(raw);
      if(typeof meta==='object' && target.hostname==='api.themoviedb.org') return Response.json(meta);
      // Fixed provider destinations; never include upstream URLs in error responses.
      let response;
      let next=new URL(raw);
      const signal=AbortSignal.timeout(12000);
      for(let step=0;step<4;step++){
        if(next.protocol!=='https:'||next.username||next.password||next.port||!['fastshare.cz','www.fastshare.cz','fastshare.cloud','www.fastshare.cloud','api.themoviedb.org'].includes(next.hostname))throw Error('provider host');
        response=await fetcher(next.toString(),{...options,redirect:'manual',signal});
        if(![301,302,303,307,308].includes(response.status))break;
        const loc=response.headers.get('Location');
        if(!loc||step===3)throw Error('provider redirect');
        const to=new URL(loc,next);
        if(next.hostname==='api.themoviedb.org'&&to.origin!==next.origin)throw Error('provider redirect');
        if(next.hostname!=='api.themoviedb.org'&&!['fastshare.cz','www.fastshare.cz','fastshare.cloud','www.fastshare.cloud'].includes(to.hostname))throw Error('provider redirect');
        next=to;
      }
      if (!response.ok && /^(?:www\.)?fastshare\.(cz|cloud)$/.test(target.hostname)) {
        upstreamFailure=response.status===403?'FS_HTTP_403':response.status===429?'FS_HTTP_429':'FS_HTTP';
      }
      return response;
    };
    const provider=createProvider({...account,...((streamlet||native)?{sort:'smallest',minimumQuality:'all'}:{}),tmdb:account.tmdb || 'cinemeta-fallback'},providerFetch);
    const found=await provider.getStreams(tmdbId,type,parsed[2],parsed[3]);
    if(native){
      const entries=await Promise.all(found.filter(x=>validNativeLink(x.url,x.headers?.Cookie)).map(async x=>({id:await h.seal({kind:'native-stream',account:match[1],url:x.url,cookie:x.headers.Cookie,exp:Math.floor(Date.now()/1000)+1800},env),name:x.title.split('\n')[0],title:x.title.split('\n')[0],sizeBytes:x.sizeBytes||0,info:x.title.split('\n').slice(1).join(' ')})));
      return h.json({streams:entries},200,request.method==='HEAD');
    }
    const preferred=!native&&!streamlet&&account.autoSelect===true?found.find(stream=>stream.autoEligible===true):null;
    const streams=(preferred?[preferred]:found).map(stream=>({name:stream.name,title:stream.title,
      // Streamlet documents Kodi-style playback links. Only opt-in /s/ gets
      // the cookie in the pipe-delimited header suffix; the ordinary Stremio
      // protocol stays unchanged. No video proxy or access-control bypass.
      url:streamlet?stream.url+'|Cookie='+encodeURIComponent(stream.headers.Cookie):stream.url,
      behaviorHints:{notWebReady:true,proxyHeaders:{request:stream.headers},bingeGroup:'kinora-'+stream.language+'-'+stream.quality}}));
    return h.json({streams},200,request.method==='HEAD');
  } catch {
    if(upstreamFailure) throw h.fail(upstreamFailure);
    return h.json({error:'Kinora nedokázala načítať zdroje. Over pripojenie, účet a prípadne TMDB kľúč.',code:'STREAM_LOOKUP'},502);
  }
}

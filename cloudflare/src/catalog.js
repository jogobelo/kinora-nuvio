// Private Kinora metadata shelves. Metadata only; a catalogue entry is not
// evidence that an authorized playable copy is available from FastShare.
const kinoraGenres = {
  'Akčné':'Action','Dobrodružné':'Adventure','Animované':'Animation',
  'Životopisné':'Biography','Komédie':'Comedy','Krimi':'Crime',
  'Dokumenty':'Documentary','Drámy':'Drama','Rodinné':'Family',
  'Fantasy':'Fantasy','Historické':'History','Horory':'Horror',
  'Mysteriózne':'Mystery','Romantické':'Romance','Sci-fi':'Sci-Fi',
  'Športové':'Sport','Thrillery':'Thriller','Vojnové':'War','Westerny':'Western'
};
const seriesExtraGenres = {'Reality':'Reality-TV','Talk show':'Talk-Show','Súťaže':'Game-Show'};
const cinemetaHosts = new Set(['v3-cinemeta.strem.io','cinemeta-catalogs.strem.io','cinemeta-live.strem.io']);
const catalogSections = [
  ['top','Populárne'],['rated','Najlepšie hodnotené'],['year','Podľa roku vydania'],
  ['family','Rodinné'],['animation','Animované'],['search','Vyhľadávanie']
];
function genresFor(type) {
  return type==='series'?{...kinoraGenres,...seriesExtraGenres}:kinoraGenres;
}
function yearsFor() {
  const end=new Date().getUTCFullYear();
  return Array.from({length:Math.max(1,end-1959)},(_,i)=>String(end-i));
}
function privateCatalogs() {
  return ['movie','series'].flatMap(type=>catalogSections.map(([id,label])=>{
    const prefix=type==='movie'?'Filmy':'Seriály';
    const extra=[];
    if(id==='top'||id==='rated')extra.push({name:'genre',options:Object.keys(genresFor(type))});
    if(id==='year')extra.push({name:'genre',options:yearsFor()});
    if(id==='search')extra.push({name:'search',isRequired:true});
    extra.push({name:'skip'});
    return {type,id:'kinora-'+id,name:prefix+' · '+label,extra};
  }));
}
function catalogParams(type,id,encoded='') {
  if(!['movie','series'].includes(type)||!catalogSections.some(([key])=>'kinora-'+key===id))throw Error('catalog');
  if(encoded.length>1500)throw Error('extra');
  // Stremio extras are a URL-encoded key/value string embedded in the path.
  const entries=new URLSearchParams(encoded);
  const keys=new Set();
  for(const [key,value] of entries) {
    if(!['genre','skip','search'].includes(key)||keys.has(key)||/[\x00-\x1f\x7f]/.test(value))throw Error('extra');
    keys.add(key);
  }
  const skip=entries.get('skip')??'0';
  if(!/^\d{1,5}$/.test(skip)||Number(skip)>5000)throw Error('skip');
  const section=id.slice('kinora-'.length), search=(entries.get('search')??'').trim();
  const genre=entries.get('genre')??'';
  const params=new URLSearchParams();
  let upstream=section==='rated'?'imdbRating':section==='year'?'year':'top';
  if(section==='search') {
    if(genre||search.length>150)throw Error('search');
    if(!search)return null;
    params.set('search',search);
  } else {
    if(search||entries.has('search'))throw Error('search');
    if(section==='year') {
      const year=genre||yearsFor()[0];
      if(!yearsFor().includes(year))throw Error('year');
      params.set('genre',year);
    } else if(section==='family'||section==='animation') {
      if(genre)throw Error('genre');
      params.set('genre',section==='family'?'Family':'Animation');
    } else if(genre) {
      const options=genresFor(type);
      if(!Object.hasOwn(options,genre))throw Error('genre');
      params.set('genre',options[genre]);
    }
  }
  if(Number(skip))params.set('skip',String(Number(skip)));
  // Encode spaces as %20 because these are path extras, not a query component.
  const extra=params.toString().replace(/\+/g,'%20');
  return 'catalog/'+type+'/'+upstream+(extra?'/'+extra:'')+'.json';
}
async function cinemetaJson(path,fetcher) {
  let target=new URL(path,'https://v3-cinemeta.strem.io/');
  const signal=AbortSignal.timeout(12000);
  for(let n=0;n<4;n++){
    if(target.protocol!=='https:'||target.username||target.password||target.port||!cinemetaHosts.has(target.hostname))throw Error('metadata redirect');
    const res=await fetcher(target.toString(),{redirect:'manual',signal,headers:{Accept:'application/json'}});
    if([301,302,303,307,308].includes(res.status)){
      const loc=res.headers.get('Location');
      if(!loc)throw Error('metadata redirect');
      target=new URL(loc,target);
      continue;
    }
    if(!res.ok)throw Error('metadata unavailable');
    const value=await res.json();
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('metadata format');
    return value;
  }
  throw Error('metadata redirect');
}
function cleanText(value,max) {
  if(typeof value!=='string')return '';
  return value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max).trim();
}
function cleanArtwork(value) {
  if(typeof value!=='string'||value.length>2048)return '';
  try {const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port?u.href:'';}catch{return '';}
}
function metaPreview(row,type) {
  if(!row||row.type!==type||!/^tt\d{1,12}$/.test(row.id)||row.adult===true||!cleanText(row.name,250))return null;
  const result={id:row.id,type,name:cleanText(row.name,250)};
  for(const k of ['poster','background','logo']) {
    const value=cleanArtwork(row[k]);if(value)result[k]=value;
  }
  for(const k of ['description','releaseInfo','imdbRating','runtime']) {
    const value=cleanText(String(row[k]??''),k==='description'?2500:100);if(value)result[k]=value;
  }
  if(Array.isArray(row.genres))result.genres=row.genres.slice(0,20).map(x=>cleanText(x,80)).filter(Boolean);
  result.posterShape='poster';
  return result;
}
// Only the existing TMDB credential is used, only on the official API. Public
// translations contain no FastShare credentials; bounded concurrent requests
// and a shared deadline prevent localization from blocking a catalog indefinitely.
const localizedMetadataCache=new Map();
const labelLanguages=[['sk','SK'],['cs','CZ'],['en','US']];
function preferredTranslation(rows,field,max){
  for(const [language,country] of labelLanguages){
    const candidates=rows.filter(x=>x?.iso_639_1===language&&x.data&&typeof x.data==='object');
    candidates.sort((a,b)=>Number(b.iso_3166_1===country)-Number(a.iso_3166_1===country));
    for(const row of candidates){const value=cleanText(row.data[field],max);if(value)return value;}
  }
  return '';
}
async function tmdbCatalogJson(path,params,credential,fetcher,signal){
  const url=new URL('https://api.themoviedb.org/3/'+path);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
  const headers={Accept:'application/json'};
  if(/^[a-f0-9]{32}$/i.test(credential))url.searchParams.set('api_key',credential);
  else headers.Authorization='Bearer '+credential;
  const response=await fetcher(url.toString(),{headers,redirect:'error',signal});
  if(!response.ok)throw Error('translation unavailable');
  return response.json();
}
async function getLocalizedMetadata(meta,credential,fetcher,signal){
  if(!credential||signal.aborted||!/^tt\d{1,12}$/.test(meta.id))return meta;
  const key=meta.type+':'+meta.id;
  let saved=localizedMetadataCache.get(key);
  if(!saved||saved.expires<Date.now()){
    const found=await tmdbCatalogJson('find/'+meta.id,{external_source:'imdb_id',language:'en-US'},credential,fetcher,signal);
    const matches=meta.type==='movie'?found.movie_results:found.tv_results;
    if(!Array.isArray(matches)||matches.length!==1||!Number.isInteger(matches[0]?.id))return meta;
    const m=matches[0], media=meta.type==='movie'?'movie':'tv';
    const translations=await tmdbCatalogJson(media+'/'+m.id+'/translations',{},credential,fetcher,signal);
    if(!Array.isArray(translations.translations))return meta;
    saved={tmdbId:m.id,values:{name:preferredTranslation(translations.translations,meta.type==='movie'?'title':'name',250)||cleanText(m.title||m.name,250),description:preferredTranslation(translations.translations,'overview',2500)||cleanText(m.overview,2500)},expires:Date.now()+6*3600000};
    if(localizedMetadataCache.size>=2000)localizedMetadataCache.delete(localizedMetadataCache.keys().next().value);
    localizedMetadataCache.set(key,saved);
  }
  return {...meta,...Object.fromEntries(Object.entries(saved.values).filter(([,v])=>v))};
}
async function localizeRows(rows,credential,fetcher){
  if(!credential||!rows.length)return rows;
  const signal=AbortSignal.timeout(9000), result=rows.slice();
  let index=0;
  await Promise.all(Array.from({length:Math.min(10,rows.length)},async()=>{
    while(index<rows.length&&!signal.aborted){
      const i=index++;try{result[i]=await getLocalizedMetadata(rows[i],credential,fetcher,signal);}catch{/* keep original */}
    }
  }));
  return result;
}
// Recent releases are intentionally not a FastShare-upload feed. Use actual
// premiere dates, not the current-year popularity list; exclude future dates.
const recentCatalogCache=new Map();
const recentPageSize=20;
function recentDate(value){
  if(typeof value!=='string')return '';
  const date=value.slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date?date:'';
}
function recentSkip(encoded){
  const params=new URLSearchParams(encoded);
  if([...params].some(([k])=>k!=='skip')||params.getAll('skip').length>1)throw Error('new releases filter');
  const skip=params.get('skip')??'0';
  if(!/^\d{1,5}$/.test(skip)||Number(skip)>5000)throw Error('skip');
  return Number(skip);
}
function recentImage(path,size){return typeof path==='string'&&/^\/[A-Za-z0-9._-]+$/.test(path)?'https://image.tmdb.org/t/p/'+size+path:undefined;}
async function recentFromTmdb(type,credential,fetcher,today,from){
  const media=type==='movie'?'movie':'tv',dateField=type==='movie'?'release_date':'first_air_date';
  const filter=type==='movie'?'primary_release_date':'first_air_date';
  const signal=AbortSignal.timeout(9000);
  const params={language:'en-US',include_adult:'false',sort_by:filter+'.desc',[filter+'.gte']:from,[filter+'.lte']:today,'vote_count.gte':'3'};
  const first=await tmdbCatalogJson('discover/'+media,{...params,page:'1'},credential,fetcher,signal);
  const pageCount=Math.min(3,Math.max(1,Number(first.total_pages)||1));
  const pages=[first,...await Promise.all(Array.from({length:pageCount-1},(_,i)=>tmdbCatalogJson('discover/'+media,{...params,page:String(i+2)},credential,fetcher,signal)))];
  if(pages.some(x=>!Array.isArray(x.results)||x.results.length>20))throw Error('new releases format');
  const candidates=[...new Map(pages.flatMap(x=>x.results).filter(x=>Number.isSafeInteger(x?.id)&&x.id>0&&x.adult!==true&&recentDate(x[dateField])>=from&&recentDate(x[dateField])<=today).map(x=>[x.id,x])).values()];
  const result=[]; let index=0;
  await Promise.all(Array.from({length:Math.min(10,candidates.length)},async()=>{
    while(index<candidates.length&&!signal.aborted){
      const row=candidates[index++];
      try{
        const detail=await tmdbCatalogJson(media+'/'+row.id,{language:'en-US',append_to_response:'external_ids,translations'},credential,fetcher,signal);
        const imdb=detail.external_ids?.imdb_id||detail.imdb_id;
        const released=recentDate(detail[dateField]||row[dateField]);
        if(!/^tt\d{1,12}$/.test(imdb)||detail.id!==row.id||detail.adult===true||released<from||released>today)continue;
        const translations=Array.isArray(detail.translations?.translations)?detail.translations.translations:[];
        const name=preferredTranslation(translations,type==='movie'?'title':'name',250)||cleanText(detail.title||detail.name||row.title||row.name,250);
        if(!name)continue;
        const description=preferredTranslation(translations,'overview',2500)||cleanText(detail.overview||row.overview,2500);
        const poster=recentImage(detail.poster_path||row.poster_path,'w500');
        const background=recentImage(detail.backdrop_path||row.backdrop_path,'w1280');
        const item=metaPreview({id:imdb,type,name,description,releaseInfo:released.slice(0,4),poster,background,genres:Array.isArray(detail.genres)?detail.genres.map(g=>g.name):[]},type);
        if(item)result.push({...item,released});
      }catch{/* skip an unverified IMDb match; never fabricate identifiers */}
    }
  }));
  if(candidates.length&&!result.length)throw Error('recent releases unavailable');
  return result;
}
async function recentFromCinemeta(type,fetcher,today,from){
  // Without a TMDB credential, use a strict dated subset of the two newest
  // year lists; never pretend that a bare year is an actual premiere date.
  const years=[today.slice(0,4),String(Number(today.slice(0,4))-1)];
  const pages=await Promise.all(years.flatMap(year=>[0,50].map(skip=>cinemetaJson('catalog/'+type+'/year/genre='+year+(skip?'&skip='+skip:'')+'.json',fetcher))));
  const result=[];
  for(const page of pages){
    if(!Array.isArray(page.metas)||page.metas.length>250)throw Error('new releases format');
    for(const row of page.metas){const released=recentDate(row.released||row.releaseDate);if(!released||released<from||released>today)continue;const item=metaPreview(row,type);if(item)result.push({...item,released});}
  }
  return result;
}
async function getRecentCatalog(type,encoded,fetcher,credential){
  if(!['movie','series'].includes(type))throw Error('catalog');
  const skip=recentSkip(encoded);
  const today=new Date().toISOString().slice(0,10),from=new Date(Date.now()-180*86400000).toISOString().slice(0,10);
  const key=type+':'+today+':'+(credential?'tmdb':'cinemeta');
  let cache=recentCatalogCache.get(key);
  if(!cache||cache.expires<Date.now()){
    const rows=credential?await recentFromTmdb(type,credential,fetcher,today,from):await recentFromCinemeta(type,fetcher,today,from);
    const seen=new Set();
    const unique=rows.sort((a,b)=>b.released.localeCompare(a.released)||a.id.localeCompare(b.id)).filter(x=>{if(seen.has(x.id))return false;seen.add(x.id);return true;});
    cache={rows:unique,expires:Date.now()+15*60*1000};
    if(recentCatalogCache.size>=8)recentCatalogCache.delete(recentCatalogCache.keys().next().value);
    recentCatalogCache.set(key,cache);
  }
  return {metas:cache.rows.slice(skip,skip+recentPageSize)};
}
async function getPrivateCatalog(type,id,encoded,fetcher,credential='') {
  if(id==='kinora-news')return getRecentCatalog(type,encoded,fetcher,credential);
  const path=catalogParams(type,id,encoded);
  if(!path)return {metas:[]};
  const data=await cinemetaJson(path,fetcher);
  if(!Array.isArray(data.metas)||data.metas.length>250)throw Error('catalog format');
  // No media links, playback headers, provider account fields or user secrets.
  return {metas:await localizeRows(data.metas.map(row=>metaPreview(row,type)).filter(Boolean),credential,fetcher)};
}
// Public, sanitized metadata only. Cache per runtime fetcher to avoid retrieving
// the complete series again when the client immediately asks for its season.
const seriesBaseByFetcher=new WeakMap(), seasonLabelsByFetcher=new WeakMap();
function boundedMap(cache,fetcher){
  let map=cache.get(fetcher);
  if(!map){map=new Map();cache.set(fetcher,map);}
  return map;
}
function cacheBounded(map,key,value,limit=250){if(map.size>=limit&&!map.has(key))map.delete(map.keys().next().value);map.set(key,value);}
async function getSeasonLabels(id,season,credential,fetcher){
  if(!credential)return new Map();
  const map=boundedMap(seasonLabelsByFetcher,fetcher),key=id+':'+season;
  const cached=map.get(key);
  if(cached&&cached.expires>Date.now())return cached.labels;
  const signal=AbortSignal.timeout(4500);
  let tmdbId=localizedMetadataCache.get('series:'+id)?.tmdbId;
  if(!Number.isInteger(tmdbId)){
    const found=await tmdbCatalogJson('find/'+id,{external_source:'imdb_id',language:'en-US'},credential,fetcher,signal);
    if(found.tv_results?.length!==1||!Number.isInteger(found.tv_results[0]?.id))return new Map();
    tmdbId=found.tv_results[0].id;
  }
  const locales=['sk-SK','cs-CZ','en-US'];
  const values=await Promise.all(locales.map(language=>tmdbCatalogJson('tv/'+tmdbId+'/season/'+season,{language},credential,fetcher,signal).catch(()=>null)));
  const byLang=values.map(value=>new Map((value?.season_number===season&&Array.isArray(value.episodes)?value.episodes:[]).filter(ep=>Number.isInteger(ep.episode_number)&&ep.episode_number>0&&ep.season_number===season).map(ep=>[ep.episode_number,ep])));
  const pick=(number,field,max)=>{
    const text=byLang.map(lang=>cleanText(lang.get(number)?.[field],max));
    const valid=t=>t&&(field!=='name'||!/^(?:episode|epizóda|epizoda)\s*#?\d+$/i.test(t));
    // TMDB may return the English fallback even when SK is requested.
    // Prefer a distinct localized value, then the original.
    return text.slice(0,2).find(t=>valid(t)&&t!==text[2])||text.find(valid)||'';
  };
  const labels=new Map();
  for(const number of new Set(byLang.flatMap(x=>[...x.keys()]))){
    const title=pick(number,'name',250),overview=pick(number,'overview',1500);
    if(title||overview)labels.set(number,{...(title?{title}:{}),...(overview?{overview}:{})});
  }
  if(labels.size&&values[0]&&values[1])cacheBounded(map,key,{labels,expires:Date.now()+15*60000});
  return labels;
}
async function getNativeEpisodes(id,season,fetcher,credential=''){
  // Request the canonical episode identities and translations concurrently.
  const [{meta},labels]=await Promise.all([getPrivateMeta('series',id,fetcher),getSeasonLabels(id,season,credential,fetcher).catch(()=>new Map())]);
  return (meta.videos||[]).filter(ep=>ep.season===season).map(ep=>{
    const merged={...ep,...labels.get(ep.episode)};
    return {...merged,showId:meta.id,show_id:meta.id,season_number:ep.season,episode_number:ep.episode,name:merged.title,air_date:ep.released,still_path:ep.thumbnail};
  });
}
async function getPrivateMeta(type,id,fetcher,credential='') {
  if(!/^tt\d{1,12}$/.test(id))throw Error('meta id');
  const cache=type==='series'?boundedMap(seriesBaseByFetcher,fetcher):null;
  const cached=cache?.get(id);
  if(cached&&cached.expires>Date.now()){
    const meta=credential?(await localizeRows([cached.meta],credential,fetcher))[0]:cached.meta;
    return {meta};
  }
  const value=await cinemetaJson('meta/'+type+'/'+id+'.json',fetcher);
  const row=value.meta;
  let meta=metaPreview(row,type);
  if(!meta||meta.id!==id)throw Error('metadata format');
  if(type==='series'&&Array.isArray(row.videos)){
    meta.videos=row.videos.slice(0,10000).filter(v=>v&&Number.isInteger(v.season)&&v.season>=0&&Number.isInteger(v.episode)&&v.episode>0&&v.id===id+':'+v.season+':'+v.episode).map(v=>{
      const entry={id:v.id,season:v.season,episode:v.episode,title:cleanText(v.title,250)||'Epizóda '+v.episode};
      for(const field of ['overview','released']){const txt=cleanText(v[field],field==='overview'?1500:60);if(txt)entry[field]=txt;}
      const image=cleanArtwork(v.thumbnail);if(image)entry.thumbnail=image;
      return entry;
    });
  }
  if(type==='series'&&Array.isArray(meta.videos)){meta.numberOfSeasons=Math.max(0,...meta.videos.map(ep=>ep.season));meta.numberOfEpisodes=meta.videos.length;}
  if(cache)cacheBounded(cache,id,{meta,expires:Date.now()+5*60000});
  if(credential)meta=(await localizeRows([meta],credential,fetcher))[0];
  return {meta};
}

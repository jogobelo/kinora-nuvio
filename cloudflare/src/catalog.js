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
    saved={values:{name:preferredTranslation(translations.translations,meta.type==='movie'?'title':'name',250)||cleanText(m.title||m.name,250),description:preferredTranslation(translations.translations,'overview',2500)||cleanText(m.overview,2500)},expires:Date.now()+6*3600000};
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
async function getPrivateCatalog(type,id,encoded,fetcher,credential='') {
  const path=catalogParams(type,id,encoded);
  if(!path)return {metas:[]};
  const data=await cinemetaJson(path,fetcher);
  if(!Array.isArray(data.metas)||data.metas.length>250)throw Error('catalog format');
  // No media links, playback headers, provider account fields or user secrets.
  return {metas:await localizeRows(data.metas.map(row=>metaPreview(row,type)).filter(Boolean),credential,fetcher)};
}
async function getPrivateMeta(type,id,fetcher,credential='') {
  if(!/^tt\d{1,12}$/.test(id))throw Error('meta id');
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
  if(credential)meta=(await localizeRows([meta],credential,fetcher))[0];
  return {meta};
}

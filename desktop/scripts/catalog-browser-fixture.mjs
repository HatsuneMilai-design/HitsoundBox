/* global window, location */
// Installed into each fresh Chrome page. Keep the transport data plain JSON.
export function installCatalogBridge({groupCount,hugeGroupSize,sample,measure=false}) {
  let callbackId=0
  window.catalogCalls=[]
  window.catalogMessages=[]
  window.catalogRevision=1
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
  const settings={displayMode:'windowed',width:1280,height:720,customCursor:false,sidebarAnimations:false,libraryCovers:false,
    siteVolume:80,localSongsFolder:'C:/SyntheticSongs',localSavedSongsFolder:'C:/SyntheticSaved',localSkinsFolder:'',
    beatmapDownloadSourceMode:'auto',updateNotifications:false,showFps:false,performanceMode:false}
  const makeDiff=(i,j)=>({path:'set'+i+'/'+j,title:'synthetic-'+i,artist:'artist',creator:'Mapper',version:'d'+j,mode:0,stars:2,statusCode:4})
  function makeSet(i) {
    if (sample && i===0) return sample
    const n=i===0?hugeGroupSize:3, difficulties=Array.from({length:n},(_,j)=>makeDiff(i,j))
    return {setKey:'set'+i,representative:difficulties[0],coverDiff:difficulties[0],difficulties,maxStars:2,addedMs:0,modifiedMs:0}
  }
  const encoder=new TextEncoder()
  const reply=(cmd,args,out)=>{
    if (!measure) return out
    // Model a serialized command result. Count its exact UTF-8 JSON and request arguments;
    // the native transport envelope, browser automation traffic and timing are separate.
    const json=JSON.stringify(out), requestJson=JSON.stringify(args??{})
    window.catalogMessages.push({cmd,offset:args?.offset,limit:args?.limit,
      requestBytes:encoder.encode(requestJson).length,responseBytes:encoder.encode(json).length,
      items:out.difficulties?.length??out.sets?.length??0})
    return JSON.parse(json)
  }
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    transformCallback:()=>++callbackId,unregisterCallback(){},convertFileSrc:x=>x,
    invoke:async(cmd,args)=>{
      if(cmd==='get_bootstrap_info') return {catalogDifficultyPaging:true,origin:location.origin,apiBase:location.origin,version:'1.1.8',dataRoot:'',port:41900,settings,auth:{signedIn:false,user:null,generation:1,online:false}}
      if(cmd==='get_saved_songs_folder_cmd') return settings.localSavedSongsFolder
      if(cmd==='get_settings') return settings
      if(cmd==='plugin:event|listen') return ++callbackId
      if(cmd==='get_frontend_ota_status'||cmd==='confirm_frontend_boot_ok') return {status:'idle'}
      const counts={totalSets:groupCount,totalDiffs:(groupCount-1)*3+hugeGroupSize,revision:window.catalogRevision,dbReady:true,error:''}
      if(cmd==='scan_local_beatmaps_cmd') return {...counts,changed:false,cancelled:false}
      if(cmd==='query_local_beatmap_page_cmd'||cmd==='query_local_beatmap_summary_page_cmd'){
        const {offset,limit}=args
        window.catalogCalls.push([offset,limit,counts.revision])
        const out={...counts,cacheHit:true,usedFts:false,isPreview:false,sets:Array.from({length:Math.min(limit,groupCount-offset)},(_,j)=>{
          const full=makeSet(offset+j)
          if(cmd==='query_local_beatmap_page_cmd') return full
          const {difficulties,...summary}=full, dots=difficulties.slice(0,14)
          return {...summary,difficultyCount:difficulties.length,previewStars:dots.map(d=>d.stars),
            previewVersions:dots.map(d=>d.version),defaultDifficulty:difficulties.at(-1)}
        })}
        return reply(cmd,args,out)
      }
      if(cmd==='query_local_beatmap_difficulty_page_cmd'){
        const i=sample && args.setKey===sample.setKey ? 0 : Number(String(args.setKey).replace(/^set/,''))
        const full=makeSet(i).difficulties, limit=Math.min(32,Math.max(1,args.limit))
        const wanted=args.path?full.findIndex(d=>d.path===args.path):-1
        const offset=wanted>=0?Math.floor(wanted/limit)*limit:args.offset
        const stale=args.revision!==counts.revision
        return reply(cmd,args,{revision:counts.revision,offset,totalDiffs:full.length,
          difficulties:stale?[]:full.slice(offset,offset+limit),error:stale?'stale_catalog':''})
      }
      return null
    },
  }
}

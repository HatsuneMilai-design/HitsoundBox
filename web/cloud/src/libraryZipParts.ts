import type { Env } from './env';
import { createSharedSoundBucket, readSharedSoundRefMetadata, soundContentKey } from './sharedSoundStorage';
import type { LibraryLiveEntry } from './libraryStorage';

// Bounded on both sides of the private binding. A large individual file stays on
// the main streaming path; at most 75 such files fit in a 300 MiB library.
const PART_BYTES = 4 * 1024 * 1024;
const PART_FILES = 100;
interface Member { key: string; size: number; digest?: string; objectVersion?: string }
type ZipObject = { body: ReadableStream<Uint8Array>; httpEtag?: string; version?: string };

async function referenceDigests(bucket:R2Bucket, keys:string[]): Promise<[string,string][]> {
  const result:[string,string][]=[];
  for (let i=0;i<keys.length;i+=6) {
    await Promise.all(keys.slice(i,i+6).map(async key=>{
      const object=await bucket.head(key).catch(()=>null);
      const ref=readSharedSoundRefMetadata(object?.customMetadata);
      if(ref) result.push([key,ref.sha256]);
    }));
  }
  return result;
}

/** Sparse attribution matches can span thousands of unrelated library prefixes. */
export async function verifySoundReferences(env:Env, keys:string[]): Promise<[string,string][]> {
  if (!env.LIBRARY_ZIP_PARTS || keys.length<=PART_FILES) return referenceDigests(env.SOUNDS,keys);
  const verified:[string,string][]=[];
  for (let i=0;i<keys.length;i+=PART_FILES) {
    const batch=keys.slice(i,i+PART_FILES);
    const namespace=env.LIBRARY_ZIP_PARTS;
    const stub=namespace.get(namespace.idFromName('references/'+batch[0].slice(0,60)+'/'+i));
    try {
      const res=await stub.fetch('https://library-zip-part/references',{method:'POST',body:JSON.stringify(batch)});
      if (res.ok) verified.push(...await res.json<[string,string][]>());
      else await res.body?.cancel();
    } catch { /* Missing evidence omits the optional label while the files remain available. */ }
  }
  return verified;
}

/** Read only the next group, after the outer ZIP stream requests its first member. */
export function libraryZipReader(env: Env, libraryId: number, entries: LibraryLiveEntry[], sizes: Map<string,number>,
  versions?: Map<string,string>, digests?: Map<string,string>) {
  const namespace = env.LIBRARY_ZIP_PARTS;
  let available = new Map<string,Uint8Array>();
  return async (index: number, signal: AbortSignal): Promise<ZipObject | null> => {
    const {key} = entries[index];
    if (namespace && entries.length >= 32 && !available.has(key)) {
      const members: Member[] = [];
      let bytes = 0;
      for (let i=index; i<entries.length && members.length < PART_FILES; i++) {
        const entry = entries[i], size = sizes.get(entry.path);
        if (!size || !Number.isSafeInteger(size) || size < 1 || size + bytes > PART_BYTES) break;
        members.push({ key:entry.key, size, digest:digests?.get(entry.key), objectVersion:versions?.get(entry.key) });
        bytes += size;
      }
      if (members.length >= 2) {
        const stub = namespace.get(namespace.idFromName(libraryId + '/' + index));
        const response = await stub.fetch('https://library-zip-part/read', { method:'POST', body:JSON.stringify(members), signal });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('音效库文件缺失或已更新，请刷新后重试下载');
        }
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.length !== bytes) throw new Error('音效库分片不完整，请重试下载');
        available = new Map();
        let offset = 0;
        for (const item of members) {
          available.set(item.key, data.subarray(offset, offset+item.size));
          offset += item.size;
        }
      }
    }
    const data = available.get(key);
    if (!data) {
      const object = await env.SOUNDS.get(key);
      const expected = sizes.get(entries[index].path);
      if (object && expected && object.size !== expected) {
        await object.body.cancel();
        throw new Error('音效库文件缺失或已更新，请刷新后重试下载');
      }
      return object;
    }
    available.delete(key);
    return {version:versions?.get(key),body:new ReadableStream({start(c){c.enqueue(data);c.close();}})};
  };
}

/** Private binding only. Each invocation has its own R2 subrequest budget, including on a cold cache. */
export class LibraryZipPartDO {
  constructor(_state: DurableObjectState, private readonly env: Env) {}
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response(null,{status:404});
    const route=new URL(request.url).pathname;
    if(route==='/references') {
      const keys=await request.json<string[]>();
      if(!Array.isArray(keys) || keys.length>PART_FILES || keys.some(key=>typeof key!=='string'||!/^(?:community\/\d+\/|sounds\/|extra\/)/.test(key))) return new Response(null,{status:400});
      return Response.json(await referenceDigests(createSharedSoundBucket(this.env),keys));
    }
    if(route!=='/read') return new Response(null,{status:404});
    const items: Member[] = await request.json();
    if (!Array.isArray(items) || items.length < 1 || items.length > PART_FILES) return new Response(null,{status:400});
    let length = 0;
    const offsets: number[] = [];
    for (const item of items) {
      if (!item || typeof item.key !== 'string' || !/^(?:community\/\d+\/|sounds\/|extra\/)/.test(item.key) ||
        !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > PART_BYTES - length ||
        (item.digest && (!/^[a-f0-9]{64}$/.test(item.digest) || !/^community\/\d+\/revisions\/[a-f0-9-]{36}\//i.test(item.key)))) {
        return new Response(null,{status:400});
      }
      offsets.push(length);
      length += item.size;
    }
    const output = new Uint8Array(length);
    const logical = createSharedSoundBucket(this.env);
    // Mutable/legacy roots cannot reuse an archive across downloads. A bounded list
    // close to this batch supplies the same logical metadata as individual pointer
    // GETs. Sparse or old, unindexed objects keep the ordinary read path.
    const groups = new Map<string,Map<string,Member>>();
    for (const item of items) if (!item.digest) {
      const prefix = /^(?:community\/\d+\/(?:revisions\/[\da-f-]{36}\/)?|sounds\/|extra\/)/i.exec(item.key)![0];
      let group=groups.get(prefix);
      if (!group) groups.set(prefix,group=new Map());
      group.set(item.key,item);
    }
    for (const [prefix, group] of groups) if (group.size >= 8) {
      const first = [...group.keys()].sort()[0];
      const page = await this.env.SOUNDS.list({prefix,startAfter:first.slice(0,-1),limit:Math.min(1000,group.size*2),include:['customMetadata']}).catch(()=>null);
      for (const object of page?.objects ?? []) {
        const member=group.get(object.key);
        const ref=readSharedSoundRefMetadata(object.customMetadata);
        if (member && ref?.size===member.size && (!member.objectVersion || (object.version || object.httpEtag)===member.objectVersion)) member.digest=ref.sha256;
      }
    }
    const sharedReads = new Map<string,Promise<ArrayBuffer | null>>();
    const bytesOf = async (item: Member) => {
      const obj = item.digest ? await this.env.SOUNDS.get(soundContentKey(item.digest)) : await logical.get(item.key);
      if (!obj || obj.size !== item.size || (!item.digest && item.objectVersion && (obj.version || obj.httpEtag) !== item.objectVersion)) {
        await obj?.body.cancel();
        return null;
      }
      return obj.arrayBuffer();
    };
    const read = async (item: Member, index: number) => {
      let operation = item.digest ? sharedReads.get(item.digest) : undefined;
      if (!operation) {
        operation = bytesOf(item);
        if (item.digest) sharedReads.set(item.digest,operation);
      }
      const bytes = await operation;
      if (!bytes || bytes.byteLength !== item.size) return false;
      output.set(new Uint8Array(bytes), offsets[index]);
      return true;
    };
    for (let i=0;i<items.length;i+=4) {
      if (request.signal.aborted) return new Response(null,{status:499});
      const present = await Promise.all(items.slice(i,i+4).map((item,j)=>read(item,i+j)));
      if (present.includes(false)) return new Response(null,{status:409});
    }
    return new Response(output);
  }
}

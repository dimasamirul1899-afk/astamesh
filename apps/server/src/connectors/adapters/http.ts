import type { AdapterResult, ConnectorAdapter, Credentials } from '../types.js';
export type HttpClient = (url:string, init?:RequestInit)=>Promise<Response>;
const safeError = (e:unknown) => new Error('Gagal menghubungkan ke layanan eksternal');
async function request(http:HttpClient,url:string,init?:RequestInit):Promise<any>{ try { const r=await http(url,{...init,signal:init?.signal??AbortSignal.timeout(10_000)}); if(!r.ok) throw new Error('Layanan eksternal menolak permintaan'); return await r.json(); } catch(e){if(e instanceof Error&&e.message==='Layanan eksternal menolak permintaan')throw e;if(e instanceof Error&&['AbortError','TimeoutError'].includes(e.name))throw new Error('Waktu tunggu layanan eksternal habis');throw safeError(e)} }
export function createHttpAdapters(http:HttpClient=fetch):Record<string,ConnectorAdapter>{
 return {
  telegram_bot:{async test(c){const x=await request(http,`https://api.telegram.org/bot${encodeURIComponent(c.token)}/getMe`);return {connected:!!x.ok,summary:{username:x.result?.username??null}}},async sendTest(c,i){await request(http,`https://api.telegram.org/bot${encodeURIComponent(c.token)}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:i.chatId,text:i.text})});return {connected:true,summary:{sent:true}}}},
  youtube:{async test(c){const x=await request(http,`https://www.googleapis.com/youtube/v3/videos?chart=mostPopular&maxResults=1&key=${encodeURIComponent(c.apiKey)}`);return {connected:true,summary:{items:Array.isArray(x.items)?x.items.length:0}}}},
  github:{async test(c){const headers={authorization:`Bearer ${c.token}`,'user-agent':'astamesh'};const x=await request(http,'https://api.github.com/user',{headers});const repos=await request(http,'https://api.github.com/user/repos?type=public&per_page=5&page=1',{headers});return {connected:true,summary:{login:x.login??null,publicRepos:Array.isArray(repos)?Math.min(repos.length,5):0}}}},
  facebook_page:{async test(c){const x=await request(http,`https://graph.facebook.com/${encodeURIComponent(c.pageId)}?fields=name&access_token=${encodeURIComponent(c.token)}`);return {connected:true,summary:{name:x.name??null}}}},
 };
}

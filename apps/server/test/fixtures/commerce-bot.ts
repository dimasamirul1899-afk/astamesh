import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Operation = 'debit' | 'credit' | 'merge' | 'create' | 'status' | 'balance';
type Json = Record<string, any>;
export async function startCommerceBotStub() {
  const temp = await mkdtemp(join(tmpdir(), 'astamesh-commerce-'));
  const secretFile = join(temp, 'secret');
  const secret = randomBytes(32).toString('hex');
  await writeFile(secretFile, secret, { mode: 0o600 });
  const counts = (): Record<Operation, number> => ({debit:0,credit:0,merge:0,create:0,status:0,balance:0});
  const state = {
    accounts: new Map<string, {balance:number;active:boolean}>(),
    calls: counts(), effects: counts(),
    replay: new Map<string, {payload:string;result:Json}>(),
    creditReject: new Map<string, string>(),
    failAfterEffect: new Set<Operation>(),
    create502: 0,
    merge502: 0,
    invoices: new Map<string, Json>(),
    mergedAmounts: new Map<string, number>(),
    settle(invoiceId: string, creditedTo: 'mesh'|'bot' = 'mesh') {
      const invoice = state.invoices.get(invoiceId);
      if (!invoice) throw new Error('Unknown fixture invoice');
      Object.assign(invoice, {status:'settled',credited_to:creditedTo,settled_at:new Date().toISOString()});
      return {...invoice};
    },
  };
  const server=createServer(async(req,res)=>{
    const send=(status:number,data:Json)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
    if(req.headers['x-asta-secret']!==secret || !req.headers['content-type']?.startsWith('application/json')) return send(403,{ok:false,error:'forbidden'});
    const url=new URL(req.url!,'http://localhost');
    const routes:Record<string,Operation>={'/internal/astac/debit-astac':'debit','/internal/astac/credit':'credit','/internal/astac/merge':'merge','/internal/topup/create':'create','/internal/topup/status':'status','/internal/astac/balance':'balance'};
    const op=routes[url.pathname];
    if(!op) return send(404,{ok:false,error:'not_found'});
    state.calls[op]++;
    if(req.method !== (op==='status'||op==='balance'?'GET':'POST')) return send(400,{ok:false,error:'bad_request'});
    let p:Json={};
    try { let raw='';for await(const chunk of req)raw+=chunk;if(raw)p=JSON.parse(raw); } catch {return send(400,{ok:false,error:'bad_request'});}
    if(op==='balance'){
      const account=state.accounts.get(url.searchParams.get('tg')!);
      return send(200,{linked:!!account,status:account?.active?'active':account?'pending':'unlinked',balance:account?.balance??0});
    }
    if(op==='status'){
      const invoice=state.invoices.get(url.searchParams.get('invoice_id')!);
      return invoice?send(200,{ok:true,...invoice}):send(404,{ok:false,error:'not_found'});
    }
    const nominal=op==='create'?p.amount_rp:p.amount_astac;
    if(!p.request_id || !Number.isSafeInteger(nominal) || nominal<(op==='create'?5000:op==='merge'?0:1) ||
       (op==='create' && (!p.mesh_user_id || !Number.isSafeInteger(nominal*50))) ||
       (op==='debit' && p.reason!=='marketplace_buy') ||
       (op==='credit' && !['marketplace_sale','marketplace_refund'].includes(p.reason))) return send(400,{ok:false,error:'bad_request'});
    const key=`${op}:${p.request_id}`, payload=JSON.stringify(p);
    const previous=state.replay.get(key);
    if(previous){
      if(previous.payload!==payload)return send(400,{ok:false,error:'bad_request'});
      return send(200,{...previous.result,...(op==='debit'?{replayed:true}:{})});
    }
    if(op==='create' && state.create502>0){state.create502--;return send(502,{ok:false,error:'invoice_failed'});}
    if(op==='merge' && state.merge502>0){state.merge502--;return send(502,{ok:false,error:'bot_unavailable'});}
    let result:Json;
    if(op==='create'){
      const invoice_id=`inv-${state.effects.create+1}`;
      result={ok:true,invoice_id,qr_string:`test-qr-${invoice_id}`,qr_image_url:'data:image/png;base64,iVBORw0KGgo=',expires_at:new Date(Date.now()+300000).toISOString(),astac_amount:nominal*50,amount_rp:nominal,status:'pending'};
      state.invoices.set(invoice_id,{...result,mesh_user_id:p.mesh_user_id,request_id:p.request_id,credited_to:null,settled_at:null});
    }else{
      const account=state.accounts.get(p.tg);
      if(!account)return send(400,{ok:false,error:'not_linked'});
      if(!account.active)return send(400,{ok:false,error:'not_active'});
      if(op==='debit' && account.balance<nominal)return send(400,{ok:false,error:'insufficient',balance:account.balance});
      if(op==='credit' && state.creditReject.has(p.tg))return send(400,{ok:false,error:state.creditReject.get(p.tg)});
      if(op==='merge' && state.mergedAmounts.has(p.mesh_user_id))return send(200,{ok:false,error:'already_merged',merged_astac:state.mergedAmounts.get(p.mesh_user_id)});
      const next=account.balance+(op==='debit'?-nominal:nominal);
      if(!Number.isSafeInteger(next))return send(400,{ok:false,error:'bad_request'});
      account.balance=next;
      if(op==='merge')state.mergedAmounts.set(p.mesh_user_id,nominal);
      result=op==='merge'?{ok:true}:{ok:true,[op==='debit'?'debited_astac':'credited_astac']:nominal,balance_after:next};
    }
    state.effects[op]++;
    state.replay.set(key,{payload,result});
    if(state.failAfterEffect.delete(op)){res.destroy();return;}
    send(200,result);
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address() as {port:number};
  return {
    baseUrl:`http://127.0.0.1:${address.port}`,secretFile,state,
    async close(){
      await new Promise<void>((resolve,reject)=>{server.close(err=>err?reject(err):resolve());server.closeAllConnections();});
      // Only the directory created by this fixture is removed.
      await rm(temp,{recursive:true,force:true});
    },
  };
}

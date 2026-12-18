import type { Db } from '../db.js';
import type { ConnectorKind, ConnectorSafe, ConnectorStatus } from './types.js';
import { uuidv7 } from '@astamesh/core';
type Row = { id:string; workspace_id:string; user_id:string; kind:ConnectorKind; label:string; status:ConnectorStatus; config:string; last_error:string|null; last_checked_at:string|null; created_at:string; updated_at:string };
export class ConnectorStore {
  constructor(public readonly db: Db) {}
  private map(r: Row): ConnectorSafe { return { id:r.id, workspaceId:r.workspace_id, userId:r.user_id, kind:r.kind, label:r.label, status:r.status, config:JSON.parse(r.config), lastError:r.last_error, lastCheckedAt:r.last_checked_at, createdAt:r.created_at, updatedAt:r.updated_at }; }
  async create(input:{workspaceId:string;userId:string;kind:ConnectorKind;label:string;config:Record<string,unknown>}):Promise<ConnectorSafe>{ const id=uuidv7(); const now=new Date().toISOString(); await this.db.run('INSERT INTO connectors (id,workspace_id,user_id,kind,label,status,config,created_at,updated_at) VALUES (?,?,?,?,?,\'disconnected\',?,?,?)',[id,input.workspaceId,input.userId,input.kind,input.label,JSON.stringify(input.config),now,now]); return (await this.getOwned(id,input.workspaceId,input.userId))!; }
  async getOwned(id:string,w:string,u:string){const r=await this.db.get<Row>('SELECT * FROM connectors WHERE id=? AND workspace_id=? AND user_id=?',[id,w,u]); return r?this.map(r):null;}
  async list(w:string,u:string){return (await this.db.all<Row>('SELECT * FROM connectors WHERE workspace_id=? AND user_id=? ORDER BY created_at',[w,u])).map(r=>this.map(r));}
  async update(id:string,status:ConnectorStatus,lastError:string|null=null){await this.db.run('UPDATE connectors SET status=?,last_error=?,last_checked_at=?,updated_at=? WHERE id=?',[status,lastError,new Date().toISOString(),new Date().toISOString(),id]);}
  async delete(id:string){await this.db.run('DELETE FROM connectors WHERE id=?',[id]);}
}

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { OFFICIAL, authorizationUrl, requirePlanGrant, validateIdToken } from './core.mjs';

export class AuthStore {
  constructor(directory, fetcher = fetch, { onResponseHeaders = null } = {}) {
    this.directory = directory;
    this.fetcher = fetcher;
    this.onResponseHeaders = onResponseHeaders;
    this.pending = new Map();
    this.refreshing = new Map();
    this.modelEpoch=0;
    this.modelRequests = new Map();
    this.jwks = null;
  }
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    this.file = path.join(this.directory, 'credentials.json');
    try { this.data = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; this.data = { hostId: 'urn:uuid:'+randomUUID(), localKey: randomBytes(32).toString('hex'), active: '', profiles: {} }; await this.save(); }
    return this;
  }
  async save() {
    const temp = this.file+'.'+randomBytes(4).toString('hex')+'.tmp';
    await writeFile(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    await rename(temp, this.file);
  }
  active() { return this.data.profiles[this.data.active]; }
  async remote(url, options = {}) {
    const response = await this.fetcher(url, { ...options, signal: options.signal || AbortSignal.timeout(30000) });
    if (!response.ok) {
      let error; try { error = await response.json(); } catch {}
      const detail = typeof error?.error === 'string' ? error.error : error?.error?.code || error?.code || '请求失败';
      throw new Error('官方服务 HTTP '+response.status+'：'+detail);
    }
    return response;
  }
  async discovery() {
    if (!this.meta) {
      this.meta = await (await this.remote(OFFICIAL.discovery)).json();
      if (this.meta.issuer !== OFFICIAL.issuer || !String(this.meta.jwks_uri).startsWith(OFFICIAL.issuer+'/')) throw new Error('OIDC discovery 不符合预期');
    }
    return this.meta;
  }
  async keys(force = false) {
    if (force || !this.jwks || Date.now() - this.jwks.at > 3600000) {
      const meta = await this.discovery();
      const jwks = await (await this.remote(meta.jwks_uri)).json();
      this.jwks = { keys: jwks.keys, at: Date.now() };
    }
    return this.jwks.keys;
  }
  start(redirectUri, clientId = '') {
    for (const [key, p] of this.pending) if (Date.now()-p.at > 600000) this.pending.delete(key);
    if (this.pending.size > 8) throw new Error('待处理登录过多，请稍后重试');
    const profile = clientId ? this.data.profiles[clientId] : undefined;
    if (clientId && !profile) throw new Error('未找到已保存的账号');
    const p = { state: randomBytes(24).toString('base64url'), nonce: randomBytes(24).toString('base64url'), verifier: randomBytes(48).toString('base64url'), redirectUri, profile, at: Date.now() };
    this.pending.set(p.state, p);
    return authorizationUrl({ ...p, hostId: this.data.hostId });
  }
  async callback(params) {
    const p = this.pending.get(params.get('state'));
    if (!p || Date.now()-p.at > 600000) throw new Error('登录 state 无效或已过期，请从控制面板重新开始');
    this.pending.delete(p.state);
    if (params.get('error')) throw new Error('登录未完成：'+params.get('error'));
    const clientId = params.get('client_id') || p.profile?.client_id;
    if (!clientId || clientId === 'dynamic_agent_client') throw new Error('未返回注册后的 client_id');
    if (p.profile && clientId !== p.profile.client_id) throw new Error('回调 client_id 与所选账号不符');
    if (!params.get('code')) throw new Error('授权未返回 code');
    // 在兑换前保留注册 ID，失败后可以重试原注册，避免重复注册。
    if (!this.data.profiles[clientId]) { this.data.profiles[clientId] = { client_id: clientId, email: '待完成授权', subject: null }; await this.save(); }
    const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: params.get('code'), code_verifier: p.verifier, redirect_uri: p.redirectUri, resource: OFFICIAL.resource });
    const tokens = await (await this.remote(OFFICIAL.token, { method: 'POST', body: form })).json();
    const scopes = requirePlanGrant(tokens);
    let claim;
    try { claim = validateIdToken(tokens.id_token, { keys: await this.keys(), clientId, nonce: p.nonce, subject: p.profile?.subject }); }
    catch { claim = validateIdToken(tokens.id_token, { keys: await this.keys(true), clientId, nonce: p.nonce, subject: p.profile?.subject }); }
    this.data.profiles[clientId] = { client_id: clientId, subject: claim.sub, email: claim.email || claim.sub, ...tokens, scopes, expiresAt: Date.now() + Number(tokens.expires_in || 3600)*1000 };
    this.data.active = clientId; await this.save();
  }
  async access(force = false) {
    const profile = this.active();
    if (!profile?.access_token) throw new Error('请先在本机控制面板登录，并允许使用 ChatGPT 套餐');
    requirePlanGrant(profile, profile.scopes?.join(' '));
    if (!force && profile.expiresAt > Date.now()+60000) return profile.access_token;
    if (this.refreshing.has(profile.client_id)) return this.refreshing.get(profile.client_id);
    const task = (async () => {
      if (!profile.refresh_token) throw new Error('授权已到期，请重新登录');
      const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: profile.client_id, refresh_token: profile.refresh_token, resource: OFFICIAL.resource });
      const tokens = await (await this.remote(OFFICIAL.token, { method: 'POST', body: form })).json();
      const scopes = requirePlanGrant(tokens, profile.scopes.join(' '));
      if (!tokens.refresh_token) throw new Error('刷新没有返回轮换后的 refresh_token，请重新登录');
      if (tokens.id_token) validateIdToken(tokens.id_token, { keys: await this.keys(), clientId: profile.client_id, subject: profile.subject });
      Object.assign(profile, tokens, { scopes, expiresAt: Date.now()+Number(tokens.expires_in || 3600)*1000 });
      await this.save(); return profile.access_token;
    })().finally(() => this.refreshing.delete(profile.client_id));
    this.refreshing.set(profile.client_id, task); return task;
  }
  async api(endpoint, { observeQuota = true, assertCurrent = () => {}, ...options } = {}) {
    const profile = this.active();
    const call = async force => {
      assertCurrent();
      if (profile !== this.active()) throw new Error('登录账号已切换');
      const token = await this.access(force);
      assertCurrent();
      if (profile !== this.active()) throw new Error('登录账号已切换');
      return this.fetcher(OFFICIAL.resource + endpoint, {
        ...options, signal: options.signal || AbortSignal.timeout(300000),
        headers: { ...options.headers, Authorization: 'Bearer ' + token },
      });
    };
    let response = await call(false);
    if (response.status === 401) { await response.body?.cancel(); response = await call(true); }
    try { assertCurrent(); } catch(err) { await response.body?.cancel(); throw err; }
    if (profile !== this.active()) {
      await response.body?.cancel();
      throw new Error('登录账号已切换');
    }
    if (observeQuota) {
      try { this.onResponseHeaders?.(response.headers); } catch {}
    }
    if (!response.ok) {
      let error; try { error = await response.json(); } catch {}
      throw new Error('官方推理 HTTP '+response.status+'：'+(error?.error?.code || error?.code || '请检查网络、套餐权限或额度'));
    }
    return response;
  }
  invalidateModelDirectory(){this.modelEpoch++;this.modelRequests.clear();this.modelCache=null;}
  async models() {
    const account = this.data.active,epoch=this.modelEpoch;
    if (this.modelCache?.account === account && this.modelCache.expires > Date.now()) return this.modelCache.models;
    if (this.modelRequests.has(account)) return this.modelRequests.get(account);
    const task=this.readModels(account,epoch).finally(()=>{if(this.modelRequests.get(account)===task)this.modelRequests.delete(account);});
    this.modelRequests.set(account, task);
    return task;
  }
  async readModels(account,epoch=this.modelEpoch) {
    const assertCurrent=()=>{if(epoch!==this.modelEpoch || account!==this.data.active)throw Object.assign(Error('账号已切换，旧目录不适用于新账号。'),{statusCode:409});};
    const body = await (await this.api('/models',{assertCurrent})).json();
    assertCurrent();
    if (!Array.isArray(body.models)) throw new Error('官方模型列表格式与当前实现不符，请核对文档');
    const models = body.models.filter(m => m.visibility === 'list' && m.slug).map(m => ({
      id: m.slug, object: 'model', owned_by: 'openai', display_name: m.display_name || m.slug,
      ...(Array.isArray(m.input_modalities) && { input_modalities: m.input_modalities }),
      metadata: {
        courtyard_plan_bridge: true,
        supported_reasoning_efforts: (m.supported_reasoning_levels || []).map(level => level.effort).filter(e => ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(e)),
        default_reasoning_effort: m.default_reasoning_level || null,
      },
    }));
    this.modelCache = { account, expires: Date.now() + 60000, models };
    return models;
  }
  async validateReasoning(model, effort) {
    const entry = (await this.models()).find(item => item.id === model);
    if (!entry?.metadata.supported_reasoning_efforts.includes(effort)) throw new Error('当前模型不支持所选思考强度，请刷新模型列表后重新选择');
  }
  async logout() {
    const p = this.active(); let revoked = true;
    if (p?.refresh_token) {
      try {
        const meta = await this.discovery();
        if (!String(meta.revocation_endpoint).startsWith(OFFICIAL.issuer+'/')) throw new Error('缺少官方撤销端点');
        await this.remote(meta.revocation_endpoint, { method: 'POST', body: new URLSearchParams({ token: p.refresh_token, token_type_hint: 'refresh_token', client_id: p.client_id }) });
      } catch { revoked = false; }
    }
    if (p) this.data.profiles[p.client_id] = { client_id: p.client_id, subject: p.subject, email: p.email };
    this.data.active = ''; await this.save(); return revoked;
  }
}

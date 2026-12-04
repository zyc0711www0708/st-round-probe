/* Round Probe v1.6.0 —— 本轮事实采集器
 * v1.6：网络层计数改为「全页面单一包装」（防止扩展被加载两次导致一条请求记两笔），
 *       并额外记录每次 HTTP 请求的 body 长度/哈希/是否流式，用来判断两次请求是不是同一份 payload。
 * 原则：只报事实，不下结论。
 */
(() => {
  'use strict';

  const VERSION = '1.11.0';

/** 把 performance.now() 换算成 HH:MM:SS，用于和上游面板对时间 */
const hhmmss = (t) => new Date(t).toTimeString().slice(0, 8);
  const TAG = `[RoundProbe v${VERSION}]`;
  const INSTANCE = Math.random().toString(36).slice(2, 8);
  const REPO_MANIFEST = 'https://raw.githubusercontent.com/zyc0711www0708/st-round-probe/main/manifest.json';
  const FOLDER = 'st-round-probe';
  const mode = { opened: false, wired: false, ui: false, requests: 0, dryRequests: 0, mvuRequests: 0, aiMsgs: 0, lastTurn: null, errors: [], boots: 0, reqLog: [], update: null };

  const getCtx = () => { try { return globalThis.SillyTavern?.getContext?.() ?? null; } catch { return null; } };

  const showFatal = (where, err) => {
    try {
      const text = `${where}: ${err && (err.stack || err.message || err)}`;
      mode.errors.push(text);
      console.error(TAG, text);
      const toastr = getCtx()?.toastr || globalThis.toastr;
      if (toastr?.error) toastr.error(text.slice(0, 400), `RoundProbe ${VERSION} 出错`);
      let bar = document.getElementById('rp-fatal');
      if (!bar && document.body) {
        bar = document.createElement('div');
        bar.id = 'rp-fatal';
        bar.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;background:#b3261e;color:#fff;font:12px/1.5 monospace;padding:8px 10px;border-radius:8px;white-space:pre-wrap;word-break:break-all;max-height:40vh;overflow:auto;';
        document.body.appendChild(bar);
      }
      if (bar) bar.textContent = `RoundProbe 出错（把这段发出去）\n${mode.errors.slice(-3).join('\n')}`;
    } catch { /* ignore */ }
  };

  const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t\u3000]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
  const clip = (s, n = 40) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

  /* ---------- 网络层：全页面单一包装 ---------- */
  const NET_RE = /\/generate(\?|$)|\/completions(\?|$)|streamGenerateContent|generateContent(\?|$)/i;
  const netRef = () => {
    if (!globalThis.__rpNet) globalThis.__rpNet = { log: [], wrapped: false, instances: 0 };
    return globalThis.__rpNet;
  };
  const netLog = () => netRef().log;
  const pathOf = (u) => {
    try {
      const s = String(u || '');
      const i = s.indexOf('://');
      const noHost = i >= 0 ? s.slice(s.indexOf('/', i + 3)) : s;
      return clip(noHost.split('?')[0], 60);
    } catch { return String(u || '').slice(0, 60); }
  };
  const bodyInfo = (init) => {
    try {
      const b = init?.body;
      if (typeof b !== 'string') return { bchars: null, bfnv: null, stream: null, pmsgs: null, phead: null, pmvu: null };
      const out = { bchars: b.length, bfnv: fnv(b), stream: /"stream"\s*:\s*true/.test(b), pmsgs: null, phead: null, pmvu: null };
      try {
        const j = JSON.parse(b);
        const arr = Array.isArray(j?.messages) ? j.messages : (Array.isArray(j?.chat) ? j.chat : null);
        if (arr) {
          out.pmsgs = arr.length;
          const last = arr[arr.length - 1];
          const c = last?.content ?? last?.mes ?? '';
          const s = typeof c === 'string' ? c : JSON.stringify(c);
          out.phead = clip(s, 40);
          out.pmvu = /^<mvu_delivery>/.test(s) || s.includes('<mvu_delivery>');
        }
      } catch { /* 非 JSON body */ }
      return out;
    } catch { return { bchars: null, bfnv: null, stream: null, pmsgs: null, phead: null, pmvu: null }; }
  };
  const wrapNetwork = () => {
    const w = globalThis;
    const R = netRef();
    R.instances += 1;
    if (R.wrapped) return true;
    const origFetch = w.fetch;
    if (typeof origFetch === 'function') {
      w.fetch = function (...args) {
        let entry = null;
        try {
          const input = args[0];
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (NET_RE.test(String(url))) {
            const bi = bodyInfo(args[1]);
            entry = { n: R.log.length + 1, t: new Date().toLocaleTimeString('zh-CN'), what: 'fetch', path: pathOf(url), status: null, ms: null, respChars: null, toolCalls: null, ...bi, by: INSTANCE };
            R.log.push(entry);
          }
        } catch { /* ignore */ }
        const t0 = performance.now();
        if (entry) entry.start = hhmmss(t0);
        const p = origFetch.apply(this, args);
        if (entry && p && typeof p.then === 'function') {
          return Promise.resolve(p).then((res) => {
            entry.status = res?.status ?? null;
            entry.ms = Math.round(performance.now() - t0);
            entry.end = hhmmss(performance.now());
            /* 旁路读取原始响应（不阻塞酒馆自己的流）：用来判断「重复是在网络层就已存在」还是「酒馆组装时才出现」 */
            try {
              if (res && typeof res.clone === 'function') {
                const dup = res.clone();
                Promise.resolve().then(() => dup.text()).then((txt) => {
                  try {
                    entry.rawChars = txt.length;
                    entry.totalMs = Math.round(performance.now() - t0);
                    entry.rawDone = hhmmss(performance.now());
                    const plain = txt.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\"/g, '"');
                    entry.rawThink = (plain.match(/<think_nya~?>/g) || []).length;
                    entry.rawGame = (plain.match(/<game~?>/g) || []).length;
                    entry.sseData = (txt.match(/^\s*data:/gm) || []).length;
                    entry.rawFnv = fnv(txt);
                    const lastOf = (key) => {
                      const rx = new RegExp('"' + key + '"\\s*:\\s*(\\d+)', 'g');
                      const hit = [...plain.matchAll(rx)];
                      return hit.length ? Number(hit[hit.length - 1][1]) : null;
                    };
                    const outTok = lastOf('completion_tokens');
                    const inTok = lastOf('prompt_tokens');
                    if (outTok != null || inTok != null) entry.usage = 'in=' + (inTok ?? '?') + ' out=' + (outTok ?? '?');
                    /* 把响应里真正吐出的文本按字段拼起来量长度：区分「内容没落地」和「思考被酒馆丢了」 */
                    const fields = { content: 0, arguments: 0, reasoning: 0, reasoning_content: 0, text: 0, thinking: 0 };
                    for (const m of txt.matchAll(/"([a-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
                      const k = m[1];
                      if (!(k in fields)) continue;
                      let v = m[2];
                      try { v = JSON.parse('"' + v + '"'); } catch { /* keep raw */ }
                      fields[k] += v.length;
                    }
                    const upSum = Object.values(fields).reduce((a, b) => a + b, 0);
                    if (upSum > 0) {
                      entry.upText = Object.entries(fields).filter(([, v]) => v > 0).map(([k, v]) => k + '=' + v).join(' ') + ' 合计=' + upSum;
                    }
                  } catch { /* ignore */ }
                }).catch(() => { entry.rawErr = true; });
              }
            } catch { /* ignore */ }
            return res;
          }, (err) => { entry.status = 'ERR'; entry.ms = Math.round(performance.now() - t0); throw err; });
        }
        return p;
      };
    }
    const X = globalThis.XMLHttpRequest;
    if (X && X.prototype && typeof X.prototype.open === 'function' && !X.prototype.__rpPatched) {
      const oOpen = X.prototype.open;
      X.prototype.open = function (method, url, ...rest) {
        if (NET_RE.test(String(url))) {
          this.__rp = { n: R.log.length + 1, t: new Date().toLocaleTimeString('zh-CN'), what: 'xhr', path: pathOf(url), method, status: null, ms: null, bchars: null, bfnv: null, by: INSTANCE };
          R.log.push(this.__rp);
        }
        return oOpen.call(this, method, url, ...rest);
      };
      const oSend = X.prototype.send;
      X.prototype.send = function (payload) {
        if (this.__rp) {
          const bi = bodyInfo({ body: payload });
          Object.assign(this.__rp, bi);
          const t0 = performance.now();
          this.addEventListener('loadend', () => { this.__rp.status = this.status; this.__rp.ms = Math.round(performance.now() - t0); });
        }
        return oSend.call(this, payload);
      };
      X.prototype.__rpPatched = true;
    }
    R.wrapped = true;
    return true;
  };
  const resetNet = () => { const l = netLog(); l.length = 0; };

  /* ---------- 文本块 ---------- */
  const THINK_RE = /<think_nya~?>[\s\S]*?<\/think_nya~?>|<report_nya~?>[\s\S]*?<\/report_nya~?>/gi;
  const blocksOf = (text, name) => {
    const out = [];
    const re = new RegExp(`<${name}~?>([\\s\\S]*?)<\\/${name}~?>`, 'gi');
    let m;
    while ((m = re.exec(text))) out.push(m[1]);
    return out;
  };
  const stripThink = (text) => String(text ?? '').replace(THINK_RE, '');
  const segsOf = (text) => {
    const raw = String(text ?? '');
    const think = blocksOf(raw, 'think_nya').concat(blocksOf(raw, 'report_nya'));
    const body = stripThink(raw);
    const game = blocksOf(body, 'game');
    const details = blocksOf(body, 'details');
    const options = blocksOf(body, 'options');
    const strayGame = blocksOf(raw, 'game').length - game.length;
    const segments = [];
    const push = (kind, arr) => arr.forEach((t2, i) => {
      const t = norm(t2);
      segments.push({ kind, i: i + 1, chars: t2.length, fnv: fnv(t), head: clip(t, 40), tail: clip(t.slice(-40), 40) });
    });
    push('think', think);
    push('game', game);
    return { think, game, segments, details: details.length, options: options.length, strayGame };
  };

  const aiMessages = () => {
    const chat = Array.isArray(getCtx()?.chat) ? getCtx().chat : [];
    const out = [];
    for (let i = 0; i < chat.length; i++) {
      const m = chat[i];
      if (m && m.is_user !== true && typeof m.mes === 'string') out.push({ msg: m, index: i });
    }
    return out;
  };
  const lastAssistant = () => { const a = aiMessages(); return a.length ? a[a.length - 1] : { msg: null, index: -1 }; };
  const prevAssistant = () => { const a = aiMessages(); return a.length >= 2 ? a[a.length - 2] : { msg: null, index: -1 }; };
  const extraOf = (msg) => (msg && typeof msg.extra === 'object' && msg.extra) ? msg.extra : {};

  /* ---------- 事实 ---------- */
  const buildFacts = () => {
    const c = getCtx();
    const { msg, index } = lastAssistant();
    const turn = mode.lastTurn || { requests: mode.requests, dryRequests: mode.dryRequests, mvuRequests: mode.mvuRequests, aiMsgs: mode.aiMsgs };
    const ex = extraOf(msg);
    const F = {
      plugin: VERSION, instance: INSTANCE, time: new Date().toLocaleString('zh-CN'),
      model: String(ex.model || c?.chatMetadata?.main_model || ''),
      api: String(ex.api || ''),
      preset: String(c?.chatMetadata?.preset_name || ''),
      chat_length: Array.isArray(c?.chat) ? c.chat.length : -1,
      requests: turn.requests, dry_requests: turn.dryRequests, mvu_requests: turn.mvuRequests, ai_msgs: turn.aiMsgs,
      wired: mode.wired, boots: mode.boots, instances: netRef().instances,
      req_log: mode.reqLog.slice(), net_count: netLog().length, net_log: netLog().slice(),
      msg_index: index, msg_chars: 0, blocks: {}, stray_game: 0, segments: [],
      extra_keys: [], token_count: ex.token_count ?? null,
      reasoning_chars: 0, reasoning_fnv: '', tool_calls: null, prev: null,
    };
    if (typeof ex.reasoning === 'string' && ex.reasoning) { F.reasoning_chars = ex.reasoning.length; F.reasoning_fnv = fnv(norm(ex.reasoning)); }
    if (!msg) return F;

    const text = String(msg.mes ?? '');
    F.msg_chars = text.length;
    const s = segsOf(text);
    F.blocks = { think: s.think.length, game: s.game.length, details: s.details, options: s.options };
    F.stray_game = s.strayGame;
    F.segments = s.segments;

    const tc = ex.tool_calls || ex.toolCalls;
    if (Array.isArray(tc)) F.tool_calls = tc.map(x => ({ name: x?.function?.name || x?.name || '?', args_chars: String(x?.function?.arguments ?? x?.args ?? '').length }));

    const { msg: pm, index: pi } = prevAssistant();
    if (pm) {
      const ps = segsOf(String(pm.mes ?? ''));
      F.prev = { index: pi, chars: String(pm.mes ?? '').length, think: ps.think.length, game: ps.game.length, segments: ps.segments };
    }
    return F;
  };

  const factsText = () => {
    const F = buildFacts();
    const L = [];
    L.push('==== Round Probe 事实采集（无结论） ====');
    L.push(`插件 ${F.plugin} / 实例 ${F.instance} / 加载次数 ${F.boots} / 网络包装实例 ${F.instances}`);
    L.push(`时间 ${F.time}`);
    L.push(`模型 ${F.model || '（空）'} | 接口 ${F.api || '（空）'} | 预设 ${F.preset || '（空）'}`);
    L.push(`聊天消息总数 ${F.chat_length} | 事件已挂接 ${F.wired}`);
    L.push(`事件层：真实请求 ${F.requests} | dry请求 ${F.dry_requests} | MVU请求 ${F.mvu_requests} | MESSAGE_RECEIVED ${F.ai_msgs}`);
    L.push(`网络层：实际发出 ${F.net_count} 次`);
    for (const nl of F.net_log) {
      const kind = nl.pmvu ? 'MVU' : (nl.pmsgs ? '正文' : '?');
      L.push(`  net#${nl.n} ${nl.start || nl.t}→${nl.end || '未完成'} [${kind}] status=${nl.status ?? '未完成'} TTFB=${nl.ms ?? '?'}ms 全程=${nl.totalMs != null ? nl.totalMs + 'ms(' + nl.rawDone + ')' : '未测完'} usage=${nl.usage || '无'} bodyChars=${nl.bchars ?? '?'} bodyFnv=${nl.bfnv ?? '?'} stream=${nl.stream ?? '?'} 载荷消息=${nl.pmsgs ?? '?'} 末条头=${nl.phead ?? '?'}`);
      if (nl.rawChars != null) L.push(`      原始响应 rawChars=${nl.rawChars} rawFnv=${nl.rawFnv} 其中 <think_nya> 出现 ${nl.rawThink} 次 / <game> 出现 ${nl.rawGame} 次 / SSE data 行 ${nl.sseData}`);
      if (nl.upText) L.push(`      上游吐出的文本 ${nl.upText}`);
    }
    if (F.net_log.length) {
      const hv = F.net_log.map(x => x.bfnv).filter(Boolean);
      const uniq = [...new Set(hv)];
      L.push(`  网络层 body 哈希去重后 ${uniq.length} 种${uniq.length && uniq.length < hv.length ? '（即存在字节相同的重复发送）' : ''}`);
    }
    if (F.req_log.length) {
      L.push('事件层请求日志：');
      for (const r of F.req_log) L.push(`  #${r.n} ${r.dry ? 'DRY' : (r.mvu ? 'MVU' : 'REAL')} msgs=${r.msgs} chars=${r.chars} tool=${r.tool} asst=${r.asst} last3=${r.last3} head=${r.lastHead}`);
    } else L.push('事件层请求日志：（空）');
    L.push(`末条AI消息 index=${F.msg_index} chars=${F.msg_chars} token_count=${F.token_count}`);
    L.push(`块数 think=${F.blocks.think} game=${F.blocks.game} details=${F.blocks.details} options=${F.blocks.options}${F.stray_game ? `（另有 ${F.stray_game} 个 thinking 区内的 <game> 已忽略）` : ''}`);
    L.push(`extra.reasoning chars=${F.reasoning_chars} fnv=${F.reasoning_fnv || '（空）'} | extra 键 ${JSON.stringify(F.extra_keys)}`);
    L.push(`extra.tool_calls ${F.tool_calls ? JSON.stringify(F.tool_calls) : '（无）'}`);
    if (F.msg_index < 0) return L.join('\n');
    L.push('分段（末条消息）：');
    for (const sg of F.segments) L.push(`  ${sg.kind}[${sg.i}] chars=${sg.chars} fnv=${sg.fnv} head=${sg.head}`);
    const same = (kind) => { const g = F.segments.filter(x => x.kind === kind); return g.length >= 2 ? g[0].fnv === g[1].fnv : null; };
    L.push(`末条消息 第1/2段 think 相同=${String(same('think'))} | game 相同=${String(same('game'))}`);
    if (F.prev) {
      L.push(`上一条AI index=${F.prev.index} chars=${F.prev.chars} think=${F.prev.think} game=${F.prev.game}`);
      for (const sg of F.prev.segments) L.push(`  prev-${sg.kind}[${sg.i}] chars=${sg.chars} fnv=${sg.fnv}`);
    }
    L.push('==== 采集结束 ====');
    return L.join('\n');
  };
  const jsonText = () => JSON.stringify(buildFacts(), null, 1);
  const rawText = () => { const { msg } = lastAssistant(); return msg ? String(msg.mes ?? '') : ''; };

  /* ---------- 复制 ---------- */
  const copyText = async (text) => {
    if (!text) return false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* next */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0;';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  };
  const toast = (kind, msg) => {
    const t = getCtx()?.toastr || globalThis.toastr;
    if (t?.[kind]) { t[kind](msg, `Round Probe ${VERSION}`); return true; }
    return false;
  };

  /* ---------- 自更新：调用酒馆自己的扩展更新接口 ---------- */
  const ST_HEADERS = () => {
    try {
      if (typeof globalThis.getRequestHeaders === 'function') return globalThis.getRequestHeaders();
      if (typeof getCtx()?.getRequestHeaders === 'function') return getCtx().getRequestHeaders();
    } catch { /* fall through */ }
    return { 'Content-Type': 'application/json' };
  };
  const stPost = async (apiPath, body) => {
    const r = await fetch(apiPath, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ST_HEADERS()),
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${apiPath} → HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 120)}`);
    return r.json().catch(() => ({}));
  };
  const fetchRemoteVersion = async () => {
    const r = await fetch(`${REPO_MANIFEST}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`取远端 manifest 失败 HTTP ${r.status}`);
    const m = await r.json();
    return String(m?.version || '');
  };
  const versionNewer = (remote, local) => {
    const a = String(remote).split('.').map(n => parseInt(n, 10) || 0);
    const b = String(local).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i] || 0, y = b[i] || 0;
      if (x > y) return true;
      if (x < y) return false;
    }
    return false;
  };
  const checkVersionInfo = async () => {
    let info = null;
    for (const name of [FOLDER, `third-party/${FOLDER}`]) {
      try { info = await stPost('/api/extensions/version', { extensionName: name }); if (info) break; }
      catch (e) { if (!/HTTP 404/.test(String(e.message))) throw e; }
    }
    const remote = await fetchRemoteVersion().catch(() => '');
    mode.update = { local: VERSION, remote, commit: info?.currentCommitHash || '', isUpToDate: info?.isUpToDate ?? null, isRepo: !!info?.currentCommitHash };
    return mode.update;
  };
  const doUpdate = async () => {
    // 依赖：扩展必须以「URL 安装」方式克隆成 git 仓库，酒馆才有 .git 可 pull
    const info = await checkVersionInfo();
    if (!info.isRepo) {
      toast('warning', '本扩展不是 git 安装，酒馆没有 .git 可拉取；只能重装 zip 或改成 URL 安装');
      return { ok: false, reason: 'no-git' };
    }
    if (info.remote && !versionNewer(info.remote, info.local)) {
      toast('info', `已是最新（本地 ${info.local} / 远端 ${info.remote}）`);
      return { ok: true, reason: 'latest' };
    }
    let res = null;
    for (const name of [FOLDER, `third-party/${FOLDER}`]) {
      try { res = await stPost('/api/extensions/update', { extensionName: name }); break; }
      catch (e) { if (!/HTTP 404/.test(String(e.message))) throw e; }
    }
    toast('success', `更新完成，2 秒后自动刷新页面（commit ${res?.shortCommitHash || '?'}）`);
    setTimeout(() => location.reload(), 2000);
    return { ok: true, reason: 'updated', res };
  };
  const updateFlow = async () => {
    try {
      const info = await checkVersionInfo();
      const newer = info.remote && versionNewer(info.remote, info.local);
      if (!info.isRepo) {
        toast('warning', `当前 ${info.local}，远端 ${info.remote || '未知'}；但本扩展不是 git 安装，无法自更新`);
        return;
      }
      if (!newer) {
        toast('info', `已是最新（${info.local}）`);
        return;
      }
      const popup = getCtx()?.callGenericPopup;
      const POPUP_TYPE = getCtx()?.POPUP_TYPE;
      if (typeof popup === 'function' && POPUP_TYPE?.CONFIRM) {
        const yes = await popup(`发现新版本 ${info.local} → ${info.remote}，现在更新并刷新？`, POPUP_TYPE.CONFIRM);
        if (!yes) return;
      }
      await doUpdate();
    } catch (e) {
      toast('error', `更新失败：${e.message}`);
      showFatal('更新失败', e);
    }
  };

  /* ---------- 原生弹窗 ---------- */
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const openViaPopup = async () => {
    const c = getCtx();
    const popup = c?.callGenericPopup;
    const POPUP_TYPE = c?.POPUP_TYPE;
    if (typeof popup !== 'function' || !POPUP_TYPE?.CONFIRM) return false;
    const facts = factsText();
    const html = `<div style="max-height:55vh;overflow:auto;text-align:left"><pre style="white-space:pre-wrap;word-break:break-all;font:12px/1.45 monospace;margin:0;color:var(--SmartThemeBodyColor,#ddd)">${escapeHtml(facts)}</pre></div>`;
    const result = await popup(html, POPUP_TYPE.CONFIRM, '', {
      wide: true, large: true, allowVerticalScrolling: true,
      customButtons: [
        { text: '复制事实', result: 1 },
        { text: '复制原文', result: 2 },
        { text: '复制JSON', result: 3 },
        { text: '更新扩展', result: 4 },
        { text: '关闭', result: 0 },
      ],
    });
    if (result === 1) { const ok = await copyText(factsText()); toast(ok ? 'success' : 'warning', ok ? '事实已复制' : '复制失败，请长按文字手动选'); }
    if (result === 2) { const ok = await copyText(rawText()); toast(ok ? 'success' : 'warning', ok ? '原文已复制' : '复制失败，请长按文字手动选'); }
    if (result === 3) { const ok = await copyText(jsonText()); toast(ok ? 'success' : 'warning', ok ? 'JSON 已复制' : '复制失败，请长按文字手动选'); }
    if (result === 4) await updateFlow();
    return true;
  };

  /* ---------- 兜底面板 ---------- */
  const S = {
    fab: 'position:fixed;right:10px;bottom:86px;z-index:2147483000;width:46px;height:46px;border-radius:50%;border:1px solid rgba(0,0,0,.25);background:#3d7eff;color:#fff;font-size:20px;line-height:44px;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.28);cursor:pointer;user-select:none;padding:0;',
    panel: 'position:fixed;left:0;right:0;bottom:0;z-index:2147483001;background:#1b1b1f;color:#e8e8ea;border-radius:12px 12px 0 0;box-shadow:0 -6px 24px rgba(0,0,0,.45);padding:10px 10px 14px;display:none;',
    head: 'display:flex;justify-content:space-between;align-items:center;font:600 14px/1.5 sans-serif;margin-bottom:8px;',
    close: 'border:0;background:transparent;color:#bbb;font-size:22px;line-height:1;padding:0 6px;cursor:pointer;',
    ta: 'width:100%;box-sizing:border-box;height:38vh;resize:vertical;background:#121216;color:#d8f0d8;border:1px solid #333;border-radius:8px;padding:8px;font:12px/1.45 monospace;white-space:pre;overflow:auto;',
    bar: 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;',
    btn: 'flex:1 1 30%;min-width:96px;padding:10px 8px;border-radius:8px;border:1px solid #444;background:#2a2a30;color:#e8e8ea;font:600 13px/1 sans-serif;cursor:pointer;',
    primary: 'flex:1 1 30%;min-width:96px;padding:10px 8px;border-radius:8px;border:1px solid #3d7eff;background:#3d7eff;color:#fff;font:600 13px/1 sans-serif;cursor:pointer;',
  };
  const ensureFallbackUi = () => {
    if (!document.body) return false;
    if (!document.getElementById('rp-panel')) {
      const panel = document.createElement('div');
      panel.id = 'rp-panel';
      panel.style.cssText = S.panel;
      panel.innerHTML = `
        <div style="${S.head}"><span>本轮事实</span><button type="button" id="rp-close" style="${S.close}">×</button></div>
        <textarea id="rp-report" readonly spellcheck="false" style="${S.ta}"></textarea>
        <div style="${S.bar}">
          <button type="button" data-rp="refresh" style="${S.btn}">重扫</button>
          <button type="button" data-rp="copy-facts" style="${S.primary}">复制事实</button>
          <button type="button" data-rp="copy-raw" style="${S.btn}">复制原文</button>
          <button type="button" data-rp="copy-json" style="${S.btn}">复制JSON</button>
          <button type="button" data-rp="update" style="${S.btn}">检查更新</button>
        </div>`;
      document.body.appendChild(panel);
      panel.querySelector('#rp-close')?.addEventListener('click', () => { panel.style.display = 'none'; mode.opened = false; });
      panel.querySelectorAll('[data-rp]').forEach(b => b.addEventListener('click', async () => {
        const act = b.dataset.rp;
        if (act === 'refresh') renderPanel();
        if (act === 'copy-facts') { const ok = await copyText(factsText()); toast(ok ? 'success' : 'warning', ok ? '已复制' : '复制失败，长按选'); }
        if (act === 'copy-raw') { const ok = await copyText(rawText()); toast(ok ? 'success' : 'warning', ok ? '已复制原文' : '复制失败，长按选'); }
        if (act === 'copy-json') { const ok = await copyText(jsonText()); toast(ok ? 'success' : 'warning', ok ? '已复制JSON' : '复制失败，长按选'); }
        if (act === 'update') { b.disabled = true; try { await updateFlow(); } finally { b.disabled = false; } }
      }));
    }
    if (!document.getElementById('rp-fab')) {
      const fab = document.createElement('button');
      fab.id = 'rp-fab';
      fab.type = 'button';
      fab.title = `Round Probe v${VERSION}`;
      fab.style.cssText = S.fab;
      fab.textContent = '🔍';
      fab.addEventListener('click', () => openAll());
      document.body.appendChild(fab);
    }
    mode.ui = true;
    return true;
  };
  const renderPanel = () => { const ta = document.getElementById('rp-report'); if (ta) ta.value = factsText(); };
  const openFallbackPanel = () => {
    ensureFallbackUi();
    const panel = document.getElementById('rp-panel');
    if (!panel) return false;
    renderPanel(); panel.style.display = 'block'; mode.opened = true; return true;
  };

  const openAll = async () => {
    try { if (await openViaPopup()) return; openFallbackPanel(); }
    catch (e) { showFatal('打开面板失败', e); openFallbackPanel(); }
  };

  /* ---------- 魔法棒 ---------- */
  const ensureWandItem = () => {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    if (document.getElementById('rp-wand-item')) return true;
    const item = document.createElement('div');
    item.id = 'rp-wand-item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-magnifying-glass"></div><span>Round Probe</span>';
    item.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); openAll(); });
    menu.appendChild(item);
    const wandBtn = document.getElementById('extensionsMenuButton');
    if (wandBtn) wandBtn.style.display = 'flex';
    return true;
  };

  /* ---------- 事件 ---------- */
  const msgChars = (arr) => arr.reduce((n, m) => n + String(m?.content ?? m?.mes ?? '').length, 0);
  const headOf = (m) => { const raw = m?.content ?? m?.mes ?? ''; const s = typeof raw === 'string' ? raw : JSON.stringify(raw); return clip(s, 46); };

  const wire = () => {
    const c = getCtx();
    const es = c?.eventSource || globalThis.eventSource;
    const et = c?.eventTypes || globalThis.event_types || {};
    if (!es || typeof es.on !== 'function' || mode.wired) return !!mode.wired;
    const on = (key, fallback, fn) => { const t = et?.[key] ?? fallback; if (t) { es.on(t, fn); return true; } return false; };

    on('MESSAGE_SENT', 'message_sent', () => {
      mode.requests = 0; mode.dryRequests = 0; mode.mvuRequests = 0; mode.aiMsgs = 0;
      mode.lastTurn = null; mode.reqLog = []; resetNet();
      try { wrapNetwork(); } catch { /* ignore */ }
    });

    on('CHAT_COMPLETION_PROMPT_READY', 'chat_completion_prompt_ready', (payload) => {
      try {
        const chat = Array.isArray(payload) ? payload : (Array.isArray(payload?.chat) ? payload.chat : []);
        const dry = String(payload?.dryRun ?? '').toLowerCase() === 'true' || payload?.dryRun === true;
        const last = chat[chat.length - 1];
        const head = headOf(last);
        const mvu = /^<mvu_delivery>/.test(head);
        if (dry) mode.dryRequests += 1; else if (mvu) mode.mvuRequests += 1; else mode.requests += 1;
        const roles = chat.map(m => String(typeof m?.role === 'string' ? m.role : (m?.is_user === true ? 'user' : '?')));
        mode.reqLog.push({ n: mode.reqLog.length + 1, dry, mvu, msgs: chat.length, chars: msgChars(chat), tool: roles.filter(r => r === 'tool').length, asst: roles.filter(r => r === 'assistant').length, last3: roles.slice(-3).join(','), lastHead: head });
      } catch (e) { showFatal('记录请求失败', e); }
    });

    on('MESSAGE_RECEIVED', 'message_received', () => {
      mode.aiMsgs += 1;
      mode.lastTurn = { requests: mode.requests, dryRequests: mode.dryRequests, mvuRequests: mode.mvuRequests, aiMsgs: mode.aiMsgs };
    });
    mode.wired = true;
    console.log(TAG, '事件已挂接');
    return true;
  };

  /* ---------- 启动 ---------- */
  const start = () => {
    mode.boots += 1;
    try { wrapNetwork(); } catch (e) { showFatal('挂网络计数失败', e); }
    try { ensureFallbackUi(); } catch (e) { showFatal('建界面失败', e); }
    try { wire(); } catch (e) { showFatal('挂事件失败', e); }
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      try { ensureWandItem(); } catch (e) { showFatal('补建菜单项失败', e); }
      try { if (!mode.wired) wire(); } catch { /* retry */ }
      try { ensureFallbackUi(); } catch { /* retry */ }
      if (document.getElementById('rp-wand-item') && mode.wired) { clearInterval(timer); }
      if (n > 240) clearInterval(timer);
    }, 500);
    try { ensureWandItem(); } catch { /* retry */ }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  try {
    const c = getCtx();
    if (c?.SlashCommandParser && c?.SlashCommand?.fromProps) {
      c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({ name: 'rp', callback: () => { openAll(); return ''; }, helpString: '打开 Round Probe 本轮事实面板' }));
    }
  } catch (e) { console.log(TAG, '斜杠命令注册失败（不影响使用）', e?.message); }

  globalThis.roundProbe = {
    version: VERSION, instance: INSTANCE,
    facts: factsText, json: jsonText, raw: rawText, open: openAll, show: openFallbackPanel,
    copyFacts: async () => { const ok = await copyText(factsText()); toast(ok ? 'success' : 'warning', ok ? '已复制' : '复制失败'); return ok; },
    update: updateFlow, checkUpdate: checkVersionInfo, forceUpdate: doUpdate,
    diag: () => ({ version: VERSION, instance: INSTANCE, boots: mode.boots, wired: mode.wired, requests: mode.requests, dryRequests: mode.dryRequests, mvuRequests: mode.mvuRequests, reqLog: mode.reqLog.slice(), netLog: netLog().slice(), netInstances: netRef().instances, wandItem: !!document.getElementById('rp-wand-item'), errors: mode.errors.slice() }),
  };
  console.log(TAG, '已加载', new Date().toLocaleString('zh-CN'));
})();
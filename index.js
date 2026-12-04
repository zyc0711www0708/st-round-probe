/* Round Probe v1.1.0 —— 本轮事实采集器
 * 设计前提：界面不依赖 style.css，全部内联样式；任何异常都想办法显示出来。
 * 入口三个：右下角悬浮按钮、魔法棒菜单项、/rp 斜杠命令。
 */
(() => {
  'use strict';

  const VERSION = '1.1.0';
  const TAG = `[RoundProbe v${VERSION}]`;
  const mode = { opened: false, wired: false, ui: false, requests: 0, aiMsgs: 0, lastTurn: null, errors: [] };

  /* ---------- 0. 先挂错误出口，后做任何事 ---------- */
  const showFatal = (where, err) => {
    try {
      const text = `${where}: ${err && (err.stack || err.message || err)}`;
      mode.errors.push(text);
      console.error(TAG, text);
      let bar = document.getElementById('rp-fatal');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'rp-fatal';
        bar.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;background:#b3261e;color:#fff;font:12px/1.5 monospace;padding:8px 10px;border-radius:8px;white-space:pre-wrap;word-break:break-all;max-height:40vh;overflow:auto;';
        document.body?.appendChild(bar);
      }
      bar.textContent = `RoundProbe 出错（把这段发出去）\n${mode.errors.slice(-3).join('\n')}`;
    } catch { /* 连错误都显示不出来就只能放弃 */ }
  };

  window.addEventListener('error', (e) => {
    const src = String(e.filename || '');
    if (src.includes('st-round-probe') || src.includes('round-probe')) showFatal('脚本异常', e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const s = String(e.reason?.stack || e.reason || '');
    if (s.includes('st-round-probe') || s.includes('round-probe')) showFatal('未处理 Promise', e.reason);
  });

  /* ---------- 1. 采集逻辑（纯函数） ---------- */
  const getCtx = () => { try { return globalThis.SillyTavern?.getContext?.() ?? null; } catch { return null; } };
  const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t\u3000]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
  const blocksOf = (text, name) => {
    const out = [];
    const re = new RegExp(`<${name}~?>([\\s\\S]*?)<\\/${name}~?>`, 'gi');
    let m;
    while ((m = re.exec(text))) out.push(m[1]);
    return out;
  };
  const clip = (s, n = 40) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

  const lastAssistant = () => {
    const chat = Array.isArray(getCtx()?.chat) ? getCtx().chat : [];
    for (let i = chat.length - 1; i >= 0; i--) {
      const m = chat[i];
      if (m && m.is_user !== true && typeof m.mes === 'string') return { msg: m, index: i };
    }
    return { msg: null, index: -1 };
  };

  const buildFacts = () => {
    const c = getCtx();
    const { msg, index } = lastAssistant();
    const turn = mode.lastTurn || { requests: mode.requests, aiMsgs: mode.aiMsgs };
    const F = {
      plugin: VERSION,
      time: new Date().toLocaleString('zh-CN'),
      model: String(c?.chatMetadata?.main_model || c?.chatMetadata?.model || globalThis.oai_settings?.openai_model || ''),
      preset: String(c?.chatMetadata?.preset_name || ''),
      chat_length: Array.isArray(c?.chat) ? c.chat.length : -1,
      requests: turn.requests,
      ai_msgs: turn.aiMsgs,
      msg_index: index,
      msg_chars: 0,
      blocks: {},
      segments: [],
      extra_keys: [],
      tool_calls: null,
    };
    if (!msg) return F;

    const text = String(msg.mes ?? '');
    F.msg_chars = text.length;
    const think = blocksOf(text, 'think_nya').concat(blocksOf(text, 'report_nya'));
    const game = blocksOf(text, 'game');
    F.blocks = { think: think.length, game: game.length, details: blocksOf(text, 'details').length, options: blocksOf(text, 'options').length };

    const push = (kind, arr) => arr.forEach((raw, i) => {
      const t = norm(raw);
      F.segments.push({ kind, i: i + 1, chars: raw.length, fnv: fnv(t), head: clip(t, 40), tail: clip(t.slice(-40), 40) });
    });
    push('think', think);
    push('game', game);

    const ex = msg.extra && typeof msg.extra === 'object' ? msg.extra : {};
    F.extra_keys = Object.keys(ex);
    const tc = ex.tool_calls || ex.toolCalls;
    if (Array.isArray(tc)) F.tool_calls = tc.map(x => ({ name: x?.function?.name || x?.name || '?', args_chars: String(x?.function?.arguments ?? x?.args ?? '').length }));
    return F;
  };

  const factsText = () => {
    const F = buildFacts();
    const L = [];
    L.push('==== Round Probe 事实采集（无结论） ====');
    L.push(`插件版本 ${F.plugin}`);
    L.push(`时间 ${F.time}`);
    L.push(`模型 ${F.model || '（空）'} | 预设 ${F.preset || '（空）'}`);
    L.push(`聊天消息总数 ${F.chat_length}`);
    L.push(`本轮请求次数 CHAT_COMPLETION_PROMPT_READY = ${F.requests}`);
    L.push(`本轮 MESSAGE_RECEIVED = ${F.ai_msgs}`);
    L.push(`末条AI消息 index=${F.msg_index} chars=${F.msg_chars}`);
    if (F.msg_index < 0) return L.join('\n');
    L.push(`块数 think=${F.blocks.think} game=${F.blocks.game} details=${F.blocks.details} options=${F.blocks.options}`);
    L.push(`消息 extra 键 ${JSON.stringify(F.extra_keys)}`);
    L.push(`extra.tool_calls ${F.tool_calls ? JSON.stringify(F.tool_calls) : '（无）'}`);
    L.push('分段：');
    for (const s of F.segments) L.push(`  ${s.kind}[${s.i}] chars=${s.chars} fnv=${s.fnv} head=${s.head} tail=${s.tail}`);
    const same = (kind) => { const g = F.segments.filter(x => x.kind === kind); return g.length >= 2 ? g[0].fnv === g[1].fnv : null; };
    L.push(`第1/2段 think 哈希相同 = ${String(same('think'))}`);
    L.push(`第1/2段 game 哈希相同 = ${String(same('game'))}`);
    L.push('==== 采集结束 ====');
    return L.join('\n');
  };
  const jsonText = () => JSON.stringify(buildFacts(), null, 1);
  const rawText = () => { const { msg } = lastAssistant(); return msg ? String(msg.mes ?? '') : ''; };

  /* ---------- 2. 界面（全内联样式） ---------- */
  const S = {
    fab: 'position:fixed;right:10px;bottom:86px;z-index:2147483000;width:46px;height:46px;border-radius:50%;border:1px solid rgba(0,0,0,.25);background:#3d7eff;color:#fff;font-size:20px;line-height:44px;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.28);cursor:pointer;user-select:none;padding:0;',
    badge: 'position:absolute;top:-4px;right:-4px;min-width:16px;height:16px;border-radius:8px;background:#ff4d4f;color:#fff;font:10px/16px sans-serif;text-align:center;padding:0 3px;',
    panel: 'position:fixed;left:0;right:0;bottom:0;z-index:2147483001;background:#1b1b1f;color:#e8e8ea;border-radius:12px 12px 0 0;box-shadow:0 -6px 24px rgba(0,0,0,.45);padding:10px 10px 14px;display:none;',
    head: 'display:flex;justify-content:space-between;align-items:center;font:600 14px/1.5 sans-serif;margin-bottom:8px;',
    close: 'border:0;background:transparent;color:#bbb;font-size:22px;line-height:1;padding:0 6px;cursor:pointer;',
    ta: 'width:100%;box-sizing:border-box;height:38vh;resize:vertical;background:#121216;color:#d8f0d8;border:1px solid #333;border-radius:8px;padding:8px;font:12px/1.45 monospace;white-space:pre;overflow:auto;',
    bar: 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;',
    btn: 'flex:1 1 30%;min-width:96px;padding:10px 8px;border-radius:8px;border:1px solid #444;background:#2a2a30;color:#e8e8ea;font:600 13px/1 sans-serif;cursor:pointer;',
    primary: 'flex:1 1 30%;min-width:96px;padding:10px 8px;border-radius:8px;border:1px solid #3d7eff;background:#3d7eff;color:#fff;font:600 13px/1 sans-serif;cursor:pointer;',
  };

  const ensureUi = () => {
    if (mode.ui && document.getElementById('rp-fab')) return true;
    if (!document.body) return false;

    if (!document.getElementById('rp-fab')) {
      const fab = document.createElement('button');
      fab.id = 'rp-fab';
      fab.type = 'button';
      fab.title = `Round Probe v${VERSION}`;
      fab.style.cssText = S.fab;
      fab.textContent = '🔍';
      const badge = document.createElement('span');
      badge.id = 'rp-badge';
      badge.style.cssText = S.badge;
      badge.textContent = '0';
      fab.appendChild(badge);
      fab.addEventListener('click', () => toggle());
      document.body.appendChild(fab);
    }

    if (!document.getElementById('rp-panel')) {
      const panel = document.createElement('div');
      panel.id = 'rp-panel';
      panel.style.cssText = S.panel;
      panel.innerHTML = `
        <div style="${S.head}"><span id="rp-title">本轮事实</span><button type="button" id="rp-close" style="${S.close}">×</button></div>
        <textarea id="rp-report" readonly spellcheck="false" style="${S.ta}"></textarea>
        <div style="${S.bar}">
          <button type="button" data-rp="refresh" style="${S.btn}">重扫</button>
          <button type="button" data-rp="copy-facts" style="${S.primary}">复制事实</button>
          <button type="button" data-rp="copy-raw" style="${S.btn}">复制原文</button>
          <button type="button" data-rp="copy-json" style="${S.btn}">复制JSON</button>
        </div>`;
      document.body.appendChild(panel);
      panel.querySelector('#rp-close').addEventListener('click', () => toggle(false));
      panel.querySelectorAll('[data-rp]').forEach(b => b.addEventListener('click', (ev) => {
        const act = b.dataset.rp;
        if (act === 'refresh') render();
        if (act === 'copy-facts') copy(factsText(), b);
        if (act === 'copy-raw') copy(rawText(), b);
        if (act === 'copy-json') copy(jsonText(), b);
      }));
    }

    ensureWandItem();
    mode.ui = true;
    return true;
  };

  const ensureWandItem = () => {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    if (document.getElementById('rp-wand-item')) return true;
    const item = document.createElement('div');
    item.id = 'rp-wand-item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-magnifying-glass"></div><span>Round Probe</span>';
    item.addEventListener('click', () => toggle(true));
    menu.appendChild(item);
    const wandBtn = document.getElementById('extensionsMenuButton');
    if (wandBtn) wandBtn.style.display = 'flex';
    return true;
  };

  const toggle = (open) => {
    const want = typeof open === 'boolean' ? open : !mode.opened;
    mode.opened = want;
    ensureUi();
    const panel = document.getElementById('rp-panel');
    if (panel) panel.style.display = want ? 'block' : 'none';
    const fab = document.getElementById('rp-fab');
    if (fab) fab.style.display = want ? 'none' : 'block';
    if (want) render();
  };

  const render = () => {
    const ta = document.getElementById('rp-report');
    if (!ta) return;
    ta.value = factsText();
    const badge = document.getElementById('rp-badge');
    if (badge) badge.textContent = String(mode.requests);
  };

  const copy = async (text, el) => {
    if (!text) { flash(el, '没有内容可复制'); return; }
    let ok = false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch { /* next */ }
    if (!ok) {
      try {
        const ta = document.getElementById('rp-report');
        const backup = ta.value;
        ta.value = text;
        ta.removeAttribute('readonly');
        ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        ta.setAttribute('readonly', 'readonly');
        ta.value = backup;
      } catch { ok = false; }
    }
    flash(el, ok ? '已复制 ✓' : '复制失败，长按文本选');
  };
  const flash = (el, msg) => {
    if (!el) return;
    const old = el.textContent;
    el.textContent = msg;
    setTimeout(() => { el.textContent = old; }, 2000);
  };

  /* ---------- 3. 事件计数 ---------- */
  const wire = () => {
    const c = getCtx();
    const es = c?.eventSource || globalThis.eventSource;
    const et = c?.eventTypes || globalThis.event_types || {};
    if (!es || typeof es.on !== 'function' || mode.wired) return !!mode.wired;
    const on = (key, fallback, fn) => {
      const t = et?.[key] ?? fallback;
      if (!t) return false;
      es.on(t, fn);
      return true;
    };
    on('MESSAGE_SENT', 'message_sent', () => { mode.requests = 0; mode.aiMsgs = 0; mode.lastTurn = null; });
    on('GENERATION_STARTED', 'generation_started', () => { if (mode.requests === 0) { mode.requests = 0; mode.aiMsgs = 0; mode.lastTurn = null; } });
    on('CHAT_COMPLETION_PROMPT_READY', 'chat_completion_prompt_ready', () => {
      mode.requests += 1;
      const badge = document.getElementById('rp-badge');
      if (badge) badge.textContent = String(mode.requests);
      if (mode.opened) render();
    });
    on('MESSAGE_RECEIVED', 'message_received', () => {
      mode.aiMsgs += 1;
      mode.lastTurn = { requests: mode.requests, aiMsgs: mode.aiMsgs };
      if (mode.opened) render();
    });
    mode.wired = true;
    console.log(TAG, '事件已挂接');
    return true;
  };

  /* ---------- 4. 启动 ---------- */
  const start = () => {
    try { ensureUi(); } catch (e) { showFatal('建界面失败', e); }
    try { wire(); } catch (e) { showFatal('挂事件失败', e); }
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      try { if (!document.getElementById('rp-fab')) ensureUi(); } catch (e) { showFatal('补建界面失败', e); }
      try { if (!mode.wired) wire(); } catch (e) { showFatal('补挂事件失败', e); }
      if (document.getElementById('rp-wand-item') && mode.wired) { clearInterval(timer); console.log(TAG, '启动完成'); }
      if (n > 240) clearInterval(timer); // 最多等 2 分钟
    }, 500);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  /* 斜杠命令兜底：/rp 打开面板 */
  try {
    const c = getCtx();
    if (c?.SlashCommandParser && c?.SlashCommand?.fromProps) {
      c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
        name: 'rp',
        callback: () => { toggle(true); return ''; },
        helpString: '打开 Round Probe 本轮事实面板',
      }));
    }
  } catch (e) { console.log(TAG, '斜杠命令注册失败（不影响使用）', e?.message); }

  globalThis.roundProbe = { version: VERSION, facts: factsText, json: jsonText, raw: rawText, show: () => toggle(true), state: () => ({ ...mode }) };
  console.log(TAG, '已加载', new Date().toLocaleString('zh-CN'));
})();
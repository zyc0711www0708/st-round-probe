/* Round Probe —— 本轮事实采集器
 * 只输出「可核对的事实」：请求次数、消息条数、块数、长度、哈希、extra 字段。
 * 不做判断、不给结论、不写建议。判断留给收报告的人。
 */
(() => {
  'use strict';

  const mode = { opened: false, wired: false, turn: { requests: 0, aiMsgs: 0 }, last: null };

  const getCtx = () => { try { return globalThis.SillyTavern?.getContext?.() ?? null; } catch { return null; } };

  const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t\u3000]+/g, ' ').replace(/\n{2,}/g, '\n').trim();

  // 32 位 FNV-1a，只用来判断「两段是不是同一份」，不是安全哈希
  const fnv = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };

  const blocksOf = (text, name) => {
    const out = [];
    const re = new RegExp(`<${name}~?>([\\s\\S]*?)<\\/${name}~?>`, 'gi');
    let m;
    while ((m = re.exec(text))) out.push(m[1]);
    return out;
  };

  const clip = (s, n = 40) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };

  const lastAssistant = () => {
    const c = getCtx();
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    for (let i = chat.length - 1; i >= 0; i--) {
      const m = chat[i];
      if (m && m.is_user !== true && typeof m.mes === 'string') return { msg: m, index: i };
    }
    return { msg: null, index: -1 };
  };

  const buildFacts = () => {
    const c = getCtx();
    const { msg, index } = lastAssistant();
    const turn = mode.last ? mode.last : { ...mode.turn };
    const F = {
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
    const details = blocksOf(text, 'details');
    const options = blocksOf(text, 'options');
    F.blocks = { think: think.length, game: game.length, details: details.length, options: options.length };

    const push = (kind, arr) => arr.forEach((raw, i) => {
      const t = norm(raw);
      F.segments.push({ kind, i: i + 1, chars: raw.length, fnv: fnv(t), head: clip(t, 40), tail: clip(String(t).slice(-40), 40) });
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
    L.push(`时间 ${F.time}`);
    L.push(`模型 ${F.model || '（空）'} | 预设 ${F.preset || '（空）'}`);
    L.push(`聊天消息总数 ${F.chat_length}`);
    L.push(`本轮请求次数 CHAT_COMPLETION_PROMPT_READY = ${F.requests}`);
    L.push(`本轮 MESSAGE_RECEIVED = ${F.ai_msgs}`);
    L.push(`末条AI消息 index=${F.msg_index} chars=${F.msg_chars}`);
    if (F.msg_index < 0) { L.push('（当前没有 AI 消息）'); return L.join('\n'); }
    L.push(`块数 think=${F.blocks.think} game=${F.blocks.game} details=${F.blocks.details} options=${F.blocks.options}`);
    L.push(`消息 extra 键 ${JSON.stringify(F.extra_keys)}`);
    L.push(`extra.tool_calls ${F.tool_calls ? JSON.stringify(F.tool_calls) : '（无）'}`);
    L.push('分段：');
    for (const s of F.segments) {
      L.push(`  ${s.kind}[${s.i}] chars=${s.chars} fnv=${s.fnv} head=${s.head} tail=${s.tail}`);
    }
    const same = (kind) => {
      const g = F.segments.filter(x => x.kind === kind);
      return g.length >= 2 ? (g[0].fnv === g[1].fnv) : null;
    };
    L.push(`第1/2段 think 哈希相同 = ${String(same('think'))}`);
    L.push(`第1/2段 game 哈希相同 = ${String(same('game'))}`);
    L.push('==== 采集结束 ====');
    return L.join('\n');
  };

  const jsonText = () => JSON.stringify(buildFacts(), null, 1);

  const rawText = () => {
    const { msg } = lastAssistant();
    return msg ? String(msg.mes ?? '') : '';
  };

  // ---------- UI ----------
  const ensureUi = () => {
    if (document.getElementById('rp-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'rp-btn';
    btn.type = 'button';
    btn.innerHTML = '<span>🔍</span><span class="rp-badge">–</span>';
    btn.addEventListener('click', () => toggle(true));
    document.body.appendChild(btn);

    const panel = document.createElement('div');
    panel.id = 'rp-panel';
    panel.innerHTML = `
      <div class="rp-head"><span>本轮事实</span><button type="button" data-rp="close">×</button></div>
      <textarea id="rp-report" readonly spellcheck="false"></textarea>
      <div class="rp-actions">
        <button type="button" data-rp="refresh">重扫</button>
        <button type="button" class="rp-primary" data-rp="copy-facts">复制事实</button>
        <button type="button" data-rp="copy-raw">复制原文</button>
        <button type="button" data-rp="copy-json">复制JSON</button>
      </div>`;
    panel.addEventListener('click', (ev) => {
      const act = ev.target?.closest?.('[data-rp]')?.dataset?.rp;
      if (act === 'close') toggle(false);
      if (act === 'refresh') render();
      if (act === 'copy-facts') copy(factsText(), ev.target);
      if (act === 'copy-raw') copy(rawText(), ev.target);
      if (act === 'copy-json') copy(jsonText(), ev.target);
    });
    document.body.appendChild(panel);
  };

  const toggle = (open) => {
    mode.opened = open;
    const panel = document.getElementById('rp-panel');
    if (!panel) return;
    panel.classList.toggle('rp-open', open);
    if (open) render();
  };

  const render = () => {
    const ta = document.getElementById('rp-report');
    if (!ta) return;
    ta.value = factsText();
    const badge = document.querySelector('#rp-btn .rp-badge');
    if (badge) badge.textContent = String(mode.turn.requests);
  };

  const copy = async (text, el) => {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
    } catch { /* fallthrough */ }
    if (!ok) {
      try {
        const ta = document.getElementById('rp-report');
        const backup = ta.value;
        ta.value = text;
        ta.removeAttribute('readonly');
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        ta.setAttribute('readonly', 'readonly');
        ta.value = backup;
      } catch { ok = false; }
    }
    if (el) {
      const old = el.textContent;
      el.textContent = ok ? '已复制 ✓' : '复制失败，长按文本';
      setTimeout(() => { el.textContent = old; }, 2000);
    }
  };

  // ---------- 事件 ----------
  const wire = () => {
    const c = getCtx();
    const es = c?.eventSource || globalThis.eventSource;
    const et = c?.eventTypes || globalThis.event_types;
    if (!es || !et || mode.wired) return !!mode.wired;
    const on = (name, fn) => { const t = et?.[name]; if (t) es.on(t, fn); else console.log('[RoundProbe] missing event', name); };
    on('MESSAGE_SENT', () => { mode.turn = { requests: 0, aiMsgs: 0 }; });
    on('GENERATION_STARTED', () => { if (mode.turn.requests === 0) mode.turn = { requests: 0, aiMsgs: 0 }; });
    on('CHAT_COMPLETION_PROMPT_READY', () => {
      mode.turn.requests += 1;
      const b = document.querySelector('#rp-btn .rp-badge');
      if (b) b.textContent = String(mode.turn.requests);
    });
    on('MESSAGE_RECEIVED', () => {
      mode.turn.aiMsgs += 1;
      mode.last = { requests: mode.turn.requests, aiMsgs: mode.turn.aiMsgs };
      if (mode.opened) render();
    });
    mode.wired = true;
    return true;
  };

  const boot = () => {
    ensureUi();
    if (wire()) return;
    let n = 0;
    const t = setInterval(() => { n += 1; if (wire() || n > 120) clearInterval(t); }, 500);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  globalThis.roundProbe = { facts: factsText, json: jsonText, raw: rawText, state: () => ({ turn: { ...mode.turn }, last: mode.last, wired: mode.wired }) };
})();
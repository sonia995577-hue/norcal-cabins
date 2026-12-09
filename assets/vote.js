(function(){
  const CFG = window.VOTE_CFG || {};
  const USER_KEY = "norcal_cabins_user_v1";
  const CACHE_KEY = "norcal_cabins_cloud_cache_v1";
  const PALETTE = ["#0F766E","#FF385C","#1E40AF","#B45309","#7C3AED","#4D7C0F","#0369A1","#BE123C"];

  function hashStr(s){
    let h = 2166136261;
    for(let i=0;i<s.length;i++){
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }
  function colorFor(nick){
    const n = (nick || "").trim().toLowerCase();
    const idx = parseInt(hashStr(n).slice(0, 4), 16) % PALETTE.length;
    return PALETTE[idx];
  }
  function userIdFor(nick){
    const norm = (nick || "").trim().toLowerCase();
    return "u_" + hashStr(norm);
  }
  function esc(s){
    return String(s == null ? "" : s)
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
      .replace(/"/g,"&quot;");
  }

  let localUser = null;
  try{
    localUser = JSON.parse(localStorage.getItem(USER_KEY) || "null");
  }catch(e){}
  if(!localUser || typeof localUser !== "object") localUser = {};

  let cloudDoc = { users: {} };
  try{
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if(c && c.users) cloudDoc = c;
  }catch(e){}

  let syncState = "syncing"; // "ok" | "syncing" | "off"
  let syncTimer = null;
  let pendingAction = null;
  let boardFilter = "all"; // "all" | "weekend" | "next_weekend"

  function saveLocal(){
    try{ localStorage.setItem(USER_KEY, JSON.stringify(localUser)); }catch(e){}
    try{ localStorage.setItem(CACHE_KEY, JSON.stringify(cloudDoc)); }catch(e){}
  }

  function ensureMyRecordInCloud(){
    if(!localUser.nick) return null;
    const uk = localUser.key || userIdFor(localUser.nick);
    localUser.key = uk;
    localUser.color = localUser.color || colorFor(localUser.nick);
    const existing = cloudDoc.users[uk] || {};
    const rec = {
      nick: localUser.nick,
      color: localUser.color,
      date_pref: localUser.date_pref || existing.date_pref || "next_weekend",
      votes: Object.assign({}, existing.votes || {}, localUser.votes || {}),
      notes: Object.assign({}, existing.notes || {}, localUser.notes || {}),
      updated_at: new Date().toISOString(),
    };
    cloudDoc.users[uk] = rec;
    return rec;
  }

  function notify(){
    updateHeaderUI();
    if(typeof window.onNorcalVotesChanged === "function"){
      window.onNorcalVotesChanged();
    }
    const bm = document.getElementById("nvBoardModal");
    if(bm && !bm.hidden) renderBoardBody();
  }

  async function syncDown(silent){
    if(!CFG.readUrl) return;
    if(!silent){ syncState = "syncing"; updateSyncBadge(); }
    try{
      const resp = await fetch(CFG.readUrl + "?_t=" + Date.now(), { cache: "no-store" });
      if(!resp.ok) throw new Error("HTTP " + resp.status);
      const txt = await resp.text();
      if(txt && txt.trim()){
        const parsed = JSON.parse(txt);
        if(parsed && typeof parsed.users === "object"){
          const uk = localUser.nick ? (localUser.key || userIdFor(localUser.nick)) : null;
          // Preserve un-pushed local edits if a write is currently queued
          const pendingLocal = (syncTimer && uk && cloudDoc.users[uk]) ? cloudDoc.users[uk] : null;
          cloudDoc = { users: parsed.users || {} };
          if(pendingLocal && uk){
            cloudDoc.users[uk] = pendingLocal;
          } else if(uk && cloudDoc.users[uk]){
            localUser.votes = Object.assign({}, cloudDoc.users[uk].votes || {});
            localUser.notes = Object.assign({}, cloudDoc.users[uk].notes || {});
            localUser.date_pref = cloudDoc.users[uk].date_pref || localUser.date_pref;
          }
          saveLocal();
        }
      }
      syncState = "ok";
    }catch(e){
      syncState = "off";
    }
    notify();
  }

  function scheduleSyncUp(){
    saveLocal();
    clearTimeout(syncTimer);
    syncState = "syncing";
    updateSyncBadge();
    syncTimer = setTimeout(async () => {
      syncTimer = null;
      if(!CFG.readUrl || !CFG.writeUrl || !localUser.nick) return;
      const rec = ensureMyRecordInCloud();
      try{
        // Read-merge-write so other devices' concurrent votes are preserved
        let latest = { users: {} };
        try{
          const gr = await fetch(CFG.readUrl + "?_t=" + Date.now(), { cache: "no-store" });
          if(gr.ok){
            const gtxt = await gr.text();
            if(gtxt && gtxt.trim()){
              const p = JSON.parse(gtxt);
              if(p && typeof p.users === "object") latest = p;
            }
          }
        }catch(_e){}
        latest.users = Object.assign({}, latest.users || {});
        latest.users[localUser.key] = rec;
        cloudDoc = latest;
        saveLocal();
        const body = "key=" + encodeURIComponent(CFG.key) + "&value=" + encodeURIComponent(JSON.stringify(latest));
        const wr = await fetch(CFG.writeUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body,
        });
        if(!wr.ok) throw new Error("Write " + wr.status);
        const wj = await wr.json();
        if(wj.status !== 1) throw new Error("Write status 0");
        syncState = "ok";
      }catch(e){
        syncState = "off";
      }
      notify();
    }, 380);
  }

  function getUser(){
    return localUser && localUser.nick ? localUser : null;
  }

  function getStats(cabinId){
    const users = Object.values(cloudDoc.users || {});
    const up = [], down = [], notes = [];
    let myVote = 0, myNote = "";
    const myKey = localUser.nick ? (localUser.key || userIdFor(localUser.nick)) : null;
    users.forEach(u => {
      if(!u || !u.nick) return;
      const v = (u.votes || {})[cabinId] || 0;
      if(v === 1) up.push({ nick: u.nick, color: u.color || colorFor(u.nick) });
      else if(v === -1) down.push({ nick: u.nick, color: u.color || colorFor(u.nick) });
      const nt = ((u.notes || {})[cabinId] || "").trim();
      if(nt) notes.push({ nick: u.nick, color: u.color || colorFor(u.nick), text: nt, time: u.updated_at || "" });
    });
    if(myKey && cloudDoc.users[myKey]){
      myVote = (cloudDoc.users[myKey].votes || {})[cabinId] || 0;
      myNote = (cloudDoc.users[myKey].notes || {})[cabinId] || "";
    }
    return {
      up, down, notes,
      score: up.length - down.length,
      total: up.length + down.length,
      myVote, myNote,
    };
  }

  function totalVotedCabinsCount(){
    const voted = new Set();
    Object.values(cloudDoc.users || {}).forEach(u => {
      Object.entries((u && u.votes) || {}).forEach(([cid, val]) => {
        if(val === 1 || val === -1) voted.add(cid);
      });
    });
    return voted.size;
  }

  function toggleVote(cabinId, dir){
    if(!localUser.nick){
      pendingAction = { type: "vote", cabinId, dir };
      openNickModal();
      return;
    }
    const uk = localUser.key || userIdFor(localUser.nick);
    localUser.key = uk;
    localUser.votes = localUser.votes || {};
    const cur = localUser.votes[cabinId] || 0;
    const next = (cur === dir) ? 0 : dir;
    localUser.votes[cabinId] = next;
    ensureMyRecordInCloud();
    scheduleSyncUp();
    notify();
    if(typeof window.toast === "function"){
      window.toast(next === 1 ? "已投「想去 👍」" : (next === -1 ? "已标「Pass 👎」" : "已取消这一票"));
    }
  }

  function setNote(cabinId, text){
    const clean = (text || "").trim().slice(0, 120);
    if(!localUser.nick){
      pendingAction = { type: "note", cabinId, text: clean };
      openNickModal();
      return;
    }
    localUser.key = localUser.key || userIdFor(localUser.nick);
    localUser.notes = localUser.notes || {};
    localUser.notes[cabinId] = clean;
    ensureMyRecordInCloud();
    scheduleSyncUp();
    notify();
    if(typeof window.toast === "function"){
      window.toast(clean ? "已保存你的留言" : "已清空留言");
    }
  }

  function setDatePref(pref){
    if(!localUser.nick){
      pendingAction = { type: "date", pref };
      openNickModal();
      return;
    }
    localUser.key = localUser.key || userIdFor(localUser.nick);
    localUser.date_pref = pref;
    ensureMyRecordInCloud();
    scheduleSyncUp();
    notify();
  }

  function ensureModals(){
    if(document.getElementById("nvNickModal")) return;
    const div = document.createElement("div");
    div.innerHTML = `
      <div class="nv-modal-bg" id="nvNickModal" hidden>
        <div class="nv-modal" role="dialog" aria-modal="true">
          <h3 style="margin:0 0 4px;font-size:18px;font-weight:850">输入你的昵称，一起投票</h3>
          <div style="font-size:12.5px;color:#57534E;line-height:1.45">不用注册也不用密码，大家就能看见你的名字、投票和留言。</div>
          <input type="text" class="nv-nick-in" id="nvNickInput" maxlength="20" placeholder="输入名字或昵称（比如 Alex / 小美）">
          <div style="margin-top:12px;font-size:12px;font-weight:750;color:#57534E">你更想去哪个周末？</div>
          <div class="nv-date-grid" id="nvNickDates">
            <button type="button" class="nv-date-btn" data-dp="weekend" aria-pressed="false">这周 12/12到14</button>
            <button type="button" class="nv-date-btn" data-dp="next_weekend" aria-pressed="true">下周 12/19到21</button>
            <button type="button" class="nv-date-btn" data-dp="either" aria-pressed="false">两周都行</button>
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
            <button type="button" class="nv-hdr-btn" id="nvNickCancel" style="padding:8px 14px">先随便看看</button>
            <button type="button" class="nv-hdr-btn pri" id="nvNickSave" style="padding:8px 16px">保存并投票</button>
          </div>
        </div>
      </div>
      <div class="nv-modal-bg" id="nvBoardModal" hidden>
        <div class="nv-modal wide" role="dialog" aria-modal="true">
          <div class="nv-mhead">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <h3>📊 大家投票汇总 &amp; 排行</h3>
              <span class="nv-sync-pill" id="nvSyncPill">云端已同步</span>
            </div>
            <div style="display:inline-flex;gap:6px;align-items:center">
              <button type="button" class="nv-hdr-btn" id="nvBoardRefresh">↻ 刷新</button>
              <button type="button" class="nv-hdr-btn" id="nvBoardClose">✕</button>
            </div>
          </div>
          <div class="nv-mbody" id="nvBoardBody"></div>
          <div class="nv-mfoot">
            <div style="display:inline-flex;gap:6px;align-items:center">
              <button type="button" class="nv-hdr-btn" id="nvBoardSwitchNick">切换昵称</button>
              <button type="button" class="nv-hdr-btn" id="nvBoardDateFilter" style="display:none"></button>
            </div>
            <button type="button" class="nv-hdr-btn pri" id="nvCopySummary" style="padding:7px 14px">📋 复制投票汇总发群里</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(div);

    const nm = document.getElementById("nvNickModal");
    const bm = document.getElementById("nvBoardModal");
    let chosenDate = localUser.date_pref || "next_weekend";

    nm.querySelectorAll("[data-dp]").forEach(btn => {
      btn.onclick = () => {
        chosenDate = btn.dataset.dp;
        nm.querySelectorAll("[data-dp]").forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
      };
    });
    document.getElementById("nvNickCancel").onclick = () => {
      pendingAction = null;
      nm.hidden = true;
    };
    nm.onclick = (e) => { if(e.target === nm){ pendingAction = null; nm.hidden = true; } };
    const submitNick = () => {
      const val = document.getElementById("nvNickInput").value.trim();
      if(!val){ document.getElementById("nvNickInput").focus(); return; }
      const uk = userIdFor(val);
      const oldCloud = (cloudDoc.users || {})[uk];
      localUser = {
        key: uk,
        nick: val,
        color: colorFor(val),
        date_pref: chosenDate,
        votes: oldCloud ? Object.assign({}, oldCloud.votes || {}) : (localUser.votes || {}),
        notes: oldCloud ? Object.assign({}, oldCloud.notes || {}) : (localUser.notes || {}),
        dismissed_banner: true,
      };
      ensureMyRecordInCloud();
      nm.hidden = true;
      const act = pendingAction;
      pendingAction = null;
      if(act){
        if(act.type === "vote") toggleVote(act.cabinId, act.dir);
        else if(act.type === "note") setNote(act.cabinId, act.text);
        else if(act.type === "date") setDatePref(act.pref);
      } else {
        scheduleSyncUp();
        notify();
      }
    };
    document.getElementById("nvNickSave").onclick = submitNick;
    document.getElementById("nvNickInput").onkeydown = (e) => { if(e.key === "Enter") submitNick(); };

    document.getElementById("nvBoardClose").onclick = () => { bm.hidden = true; };
    bm.onclick = (e) => { if(e.target === bm) bm.hidden = true; };
    document.getElementById("nvBoardRefresh").onclick = () => syncDown(false);
    document.getElementById("nvBoardSwitchNick").onclick = () => { bm.hidden = true; openNickModal(); };
    document.getElementById("nvCopySummary").onclick = copyLeaderboardSummary;
  }

  function openNickModal(){
    ensureModals();
    const nm = document.getElementById("nvNickModal");
    const inp = document.getElementById("nvNickInput");
    inp.value = localUser.nick || "";
    const curDp = localUser.date_pref || "next_weekend";
    nm.querySelectorAll("[data-dp]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.dp === curDp)));
    nm.hidden = false;
    setTimeout(() => inp.focus(), 40);
  }

  function updateSyncBadge(){
    const el = document.getElementById("nvSyncPill");
    if(!el) return;
    if(syncState === "ok"){ el.textContent = "云端已同步"; el.className = "nv-sync-pill"; }
    else if(syncState === "syncing"){ el.textContent = "同步中..."; el.className = "nv-sync-pill"; }
    else { el.textContent = "离线暂存"; el.className = "nv-sync-pill off"; }
  }

  function updateHeaderUI(){
    const uBtn = document.getElementById("nvUserBtn");
    if(uBtn){
      if(localUser.nick){
        uBtn.innerHTML = `<span class="nv-dot" style="background:${esc(localUser.color || colorFor(localUser.nick))}"></span><span>${esc(localUser.nick)}</span>`;
        uBtn.title = "点击修改昵称或出行时间偏好";
      } else {
        uBtn.textContent = "👤 输入昵称";
        uBtn.title = "输入昵称后即可与朋友同步投票";
      }
    }
    const bCnt = document.getElementById("nvTotalBadge");
    if(bCnt){
      const n = totalVotedCabinsCount();
      bCnt.textContent = String(n);
      bCnt.style.display = n > 0 ? "inline-block" : "none";
    }
    updateSyncBadge();
  }

  function buildRankedCabins(){
    const cat = window.NV_CATALOG || {};
    const ids = new Set(Object.keys(cat));
    Object.values(cloudDoc.users || {}).forEach(u => {
      Object.keys((u && u.votes) || {}).forEach(id => ids.add(id));
      Object.keys((u && u.notes) || {}).forEach(id => ids.add(id));
    });
    const rows = [];
    ids.forEach(cid => {
      const st = getStats(cid);
      if(st.total === 0 && st.notes.length === 0) return;
      const meta = cat[cid] || { id: cid, title: cid, price: "", drive: "", town: "", thumb: "", mode: "next_weekend" };
      if(boardFilter !== "all" && meta.mode && meta.mode !== "both" && meta.mode !== boardFilter) return;
      rows.push({ meta, st });
    });
    rows.sort((a, b) => (b.st.score - a.st.score) || (b.st.up.length - a.st.up.length) || (b.st.notes.length - a.st.notes.length));
    return rows;
  }

  function renderBoardBody(){
    const body = document.getElementById("nvBoardBody");
    if(!body) return;
    updateSyncBadge();
    const users = Object.values(cloudDoc.users || {}).filter(u => u && u.nick);
    const dpGroups = { weekend: [], next_weekend: [], either: [] };
    users.forEach(u => {
      const dp = u.date_pref || "next_weekend";
      if(dpGroups[dp]) dpGroups[dp].push(u);
    });
    const myDp = localUser.nick ? (localUser.date_pref || "next_weekend") : "";
    const dpMeta = [
      ["weekend", "这周 12/12到14"],
      ["next_weekend", "下周 12/19到21"],
      ["either", "两周都可以"],
    ];

    const peopleHtml = users.length
      ? users.map(u => `<span class="nv-vchip"><span class="nv-dot" style="background:${esc(u.color || colorFor(u.nick))}"></span>${esc(u.nick)}</span>`).join("")
      : `<span style="font-size:12px;color:#8F8982">还没有人投票，点下方任意日期或卡片上的 👍 成为第 1 个！</span>`;

    const ranked = buildRankedCabins();
    const filterTabs = `
      <div style="display:inline-flex;gap:5px">
        ${[["all","全部"],["weekend","本周末"],["next_weekend","下周末"]].map(([k,lbl]) =>
          `<button type="button" class="nv-vbtn ${boardFilter===k?"up-on":""}" data-bf="${k}">${lbl}</button>`
        ).join("")}
      </div>`;

    const rowsHtml = ranked.length
      ? ranked.map(({ meta, st }, i) => `
          <div class="nv-lb-row" data-jump-cid="${esc(meta.id)}">
            ${meta.thumb ? `<img class="nv-lb-thumb" src="${esc(meta.thumb)}" alt="">` : `<div class="nv-lb-thumb"></div>`}
            <div style="min-width:0">
              <div class="nv-lb-top">
                <div class="nv-lb-title">#${i+1} ${esc(meta.title)}</div>
                <span class="nv-lb-score">👍 ${st.up.length}${st.down.length ? " · 👎 " + st.down.length : ""}</span>
              </div>
              <div class="nv-lb-meta">${esc(meta.town || "")} ${meta.drive ? "· " + esc(meta.drive) : ""} ${meta.price ? "· " + esc(meta.price) : ""}</div>
              <div class="nv-voters" style="margin-top:6px">
                ${st.up.map(u => `<span class="nv-vchip"><span class="nv-dot" style="background:${esc(u.color)}"></span>👍 ${esc(u.nick)}</span>`).join("")}
                ${st.down.map(u => `<span class="nv-vchip dn"><span class="nv-dot" style="background:${esc(u.color)}"></span>${esc(u.nick)}</span>`).join("")}
              </div>
              ${st.notes.map(nt => `<div style="margin-top:5px;font-size:12px;color:#1F1D1A;background:#F7F5F0;padding:4px 8px;border-radius:8px"><b style="color:${esc(nt.color)}">${esc(nt.nick)}：</b>${esc(nt.text)}</div>`).join("")}
            </div>
          </div>`).join("")
      : `<div style="padding:26px 12px;text-align:center;color:#8F8982;font-size:13px;border:1px dashed rgba(31,29,26,.15);border-radius:14px">当前这一栏还没有票数，关掉弹窗给喜欢的房子点一个「👍 想去」吧！</div>`;

    body.innerHTML = `
      <div class="nv-sec-title"><span>1. 出行时间大家更倾向（点击直接投你的时间）</span></div>
      <div class="nv-poll-grid">
        ${dpMeta.map(([k, lbl]) => `
          <button type="button" class="nv-poll-card ${myDp===k?"mine":""}" data-pick-dp="${k}">
            <div class="nv-poll-top"><span>${lbl}</span><span class="nv-poll-cnt">${dpGroups[k].length} 票</span></div>
            <div class="nv-voters" style="margin-top:6px">
              ${dpGroups[k].map(u => `<span class="nv-vchip"><span class="nv-dot" style="background:${esc(u.color || colorFor(u.nick))}"></span>${esc(u.nick)}</span>`).join("") || `<span style="font-size:11px;color:#8F8982">暂无</span>`}
            </div>
          </button>`).join("")}
      </div>
      <div class="nv-sec-title"><span>2. 已参与的小伙伴 (${users.length} 人)</span></div>
      <div class="nv-voters" style="margin-bottom:16px">${peopleHtml}</div>
      <div class="nv-sec-title"><span>3. 小木屋实时票数排行 (点击可直接看大图)</span>${filterTabs}</div>
      <div>${rowsHtml}</div>
    `;

    body.querySelectorAll("[data-pick-dp]").forEach(btn => {
      btn.onclick = () => setDatePref(btn.dataset.pickDp);
    });
    body.querySelectorAll("[data-bf]").forEach(btn => {
      btn.onclick = () => { boardFilter = btn.dataset.bf; renderBoardBody(); };
    });
    body.querySelectorAll("[data-jump-cid]").forEach(row => {
      row.onclick = () => {
        const cid = row.dataset.jumpCid;
        document.getElementById("nvBoardModal").hidden = true;
        if(typeof window.onNorcalJumpCabin === "function"){
          window.onNorcalJumpCabin(cid);
        }
      };
    });
  }

  function openBoardModal(){
    ensureModals();
    const bm = document.getElementById("nvBoardModal");
    bm.hidden = false;
    renderBoardBody();
    syncDown(false);
  }

  function copyLeaderboardSummary(){
    const users = Object.values(cloudDoc.users || {}).filter(u => u && u.nick);
    const ranked = buildRankedCabins().slice(0, 6);
    const dpCnt = { weekend: 0, next_weekend: 0, either: 0 };
    users.forEach(u => { const d = u.date_pref || "next_weekend"; if(dpCnt[d] != null) dpCnt[d]++; });
    const lines = [
      "🏡 北加 12 月小木屋投票结果",
      `时间偏好：这周 ${dpCnt.weekend} 票 · 下周 ${dpCnt.next_weekend} 票 · 都行 ${dpCnt.either} 票`,
      "",
    ];
    ranked.forEach(({ meta, st }, idx) => {
      const names = st.up.map(u => u.nick).join("、");
      lines.push(`${idx+1}. ${meta.title} (${meta.price || ""}) · 👍${st.up.length}${names ? " (" + names + ")" : ""}`);
      st.notes.forEach(nt => lines.push(`   ${nt.nick}: ${nt.text}`));
    });
    if(!ranked.length) lines.push("暂时还没有房源得票，大家快去链接里点 👍 投票吧！");
    lines.push("", window.location.href.split("#")[0]);
    const txt = lines.join("\n");
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(txt).then(() => {
        if(typeof window.toast === "function") window.toast("已复制投票汇总，直接去群里粘贴吧");
      }).catch(() => {});
    }
  }

  function cardVoteRowHtml(cabinId){
    const st = getStats(cabinId);
    const chips = [
      ...st.up.map(u => `<span class="nv-vchip"><span class="nv-dot" style="background:${esc(u.color)}"></span>${esc(u.nick)}</span>`),
      ...st.down.map(u => `<span class="nv-vchip dn"><span class="nv-dot" style="background:${esc(u.color)}"></span>${esc(u.nick)}</span>`),
    ].join("");
    return `
      <div class="nv-card-votes" onclick="event.stopPropagation()">
        <div class="nv-vbtns">
          <button type="button" class="nv-vbtn ${st.myVote===1?"up-on":""}" data-nv-up="${esc(cabinId)}">👍 想去${st.up.length?" "+st.up.length:""}</button>
          <button type="button" class="nv-vbtn ${st.myVote===-1?"dn-on":""}" data-nv-dn="${esc(cabinId)}" title="Pass">${st.down.length?"👎 "+st.down.length:"👎"}</button>
        </div>
        ${chips ? `<div class="nv-voters">${chips}</div>` : ""}
      </div>`;
  }

  function detailVoteBoxHtml(cabinId, inputId){
    const st = getStats(cabinId);
    const chips = [
      ...st.up.map(u => `<span class="nv-vchip"><span class="nv-dot" style="background:${esc(u.color)}"></span>👍 ${esc(u.nick)}</span>`),
      ...st.down.map(u => `<span class="nv-vchip dn"><span class="nv-dot" style="background:${esc(u.color)}"></span>👎 ${esc(u.nick)}</span>`),
    ].join("");
    const notesHtml = st.notes.map(nt => `
      <div class="nv-note-item">
        <span class="nv-dot" style="background:${esc(nt.color)}"></span>
        <span><b>${esc(nt.nick)}：</b>${esc(nt.text)}</span>
      </div>`).join("");
    return `
      <div class="nv-box" onclick="event.stopPropagation()">
        <div class="nv-box-top">
          <div class="nv-vbtns">
            <button type="button" class="nv-vbtn lg ${st.myVote===1?"up-on":""}" data-nv-up="${esc(cabinId)}">👍 想去${st.up.length?" ("+st.up.length+")":""}</button>
            <button type="button" class="nv-vbtn lg ${st.myVote===-1?"dn-on":""}" data-nv-dn="${esc(cabinId)}">👎 Pass${st.down.length?" ("+st.down.length+")":""}</button>
          </div>
          <div class="nv-voters">${chips || `<span style="font-size:11.5px;color:#8F8982">还没有人表态</span>`}</div>
        </div>
        ${notesHtml ? `<div class="nv-note-list">${notesHtml}</div>` : ""}
        <div class="nv-note-form">
          <input type="text" class="nv-note-in" id="${esc(inputId)}" maxlength="120" value="${esc(st.myNote)}" placeholder="留一句评价或偏好，大家都能看到">
          <button type="button" class="nv-note-send" data-nv-send="${esc(cabinId)}" data-nv-inp="${esc(inputId)}">发送</button>
        </div>
      </div>`;
  }

  function bindVoteEvents(root){
    if(!root) return;
    root.querySelectorAll("[data-nv-up]").forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); toggleVote(btn.dataset.nvUp, 1); };
    });
    root.querySelectorAll("[data-nv-dn]").forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); toggleVote(btn.dataset.nvDn, -1); };
    });
    root.querySelectorAll("[data-nv-send]").forEach(btn => {
      const inp = document.getElementById(btn.dataset.nvInp);
      const go = (e) => { if(e) e.stopPropagation(); setNote(btn.dataset.nvSend, inp ? inp.value : ""); };
      btn.onclick = go;
      if(inp){
        inp.onkeydown = (e) => { e.stopPropagation(); if(e.key === "Enter") go(); };
      }
    });
  }

  function dismissBanner(){
    localUser.dismissed_banner = true;
    saveLocal();
    notify();
  }
  function shouldShowBanner(){
    return !localUser.nick && !localUser.dismissed_banner;
  }

  window.NorcalVote = {
    getUser,
    getStats,
    toggleVote,
    setNote,
    setDatePref,
    openNickModal,
    openBoardModal,
    cardVoteRowHtml,
    detailVoteBoxHtml,
    bindVoteEvents,
    shouldShowBanner,
    dismissBanner,
    syncDown,
  };

  function boot(){
    ensureModals();
    updateHeaderUI();
    const uBtn = document.getElementById("nvUserBtn");
    const bBtn = document.getElementById("nvBoardBtn");
    if(uBtn) uBtn.onclick = openNickModal;
    if(bBtn) bBtn.onclick = openBoardModal;
    syncDown(true);
    setInterval(() => {
      if(document.visibilityState === "visible") syncDown(true);
    }, 15000);
    document.addEventListener("visibilitychange", () => {
      if(document.visibilityState === "visible") syncDown(true);
    });
    const sp = new URLSearchParams(window.location.search);
    if(sp.get("board") === "1" || window.location.hash === "#board"){
      setTimeout(openBoardModal, 120);
    }
  }
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();

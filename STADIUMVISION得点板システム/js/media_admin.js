/* ==========================================================================
   スタジアムビジョン得点板 - 管理画面「素材出し」タブ
   - media/ フォルダの素材（選手紹介スライド・次戦告知・VTR・ロゴ動画・ライブ）を、種類とグループで並べて一覧にする
   - 一覧を押すと PREVIEW（緑）に入るだけ。ビジョンに出すのは TAKE（赤）だけ。押し間違いを防ぐため
   - 次へ・前へ、TAKEで次を自動でPREVIEWへ、キー操作（Space/Enter＝TAKE、←→＝前・次）
   - 素材を足したときは、サーバーが5秒ごとに見張って一覧を更新する（「⟳ 読み直す」でもすぐ読み直せる）
   ※ dashboard.js より先に読み込む（ここは関数を用意するだけ。呼び出すのは dashboard.js）
   ※ dashboard.js の部品（state・control・$・$$・showError・SCREENS・SCREEN など）を使う
   ========================================================================== */

let mediaData = { categories: [], problems: [] };
let mediaLoadError = "";          // 一覧を読めなかったときの理由（空なら読めている）
let mediaCatSel = "";             // 開いている種類（フォルダ名）
let mediaGroupSel = "";           // 開いているグループ（フォルダ名）
let mediaLoadedOnce = false;
let mediaPendingTarget = null;    // 「ファイルを追加」「フォルダを追加」を押した時点の追加先（選んでいる間に画面が動いても、押したときの場所に入れる）
let mediaLastPreview = null;      // 前回描いたときのPREVIEW（変わったときだけ、種類・グループを追従させる）
let mediaTakeLockUntil = 0;       // TAKEの連打で2枚進まないよう、押してから少しだけ効かなくする

const MEDIA_ENC = p => p.split("/").map(encodeURIComponent).join("/");
const MEDIA_ESC = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function loadMedia() {
    try {
        const res = await fetch("/api/media");
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        mediaData = body;
        mediaLoadError = "";
        // 最初に一覧が届いたときは、PREVIEWの素材の種類・グループを開く（状態が先に届いていても追従できるように）
        if (!mediaLoadedOnce) { mediaLoadedOnce = true; mediaLastPreview = null; }
    } catch (e) {
        mediaLoadError = `素材の一覧を読み込めません（${e.message}）`;
    }
    buildMediaAdmin();
}

function mediaFind(ref) {
    for (const c of mediaData.categories) for (const g of c.groups) {
        const it = g.items.find(i => i.path === ref);
        if (it) return { cat: c, group: g, item: it };
    }
    return null;
}

const mediaCatKey = c => c.key || c.folder;

function buildMediaAdmin() {
    const box = $("#md-admin");
    if (!box) return;
    // 問題の知らせ（消さずに出し続ける）
    const probs = [...(mediaLoadError ? [mediaLoadError] : []), ...(mediaData.problems || [])];
    const pb = $("#md-problems");
    pb.classList.toggle("hidden", probs.length === 0);
    pb.innerHTML = probs.map(p => `<div>⚠ ${MEDIA_ESC(p)}</div>`).join("");

    // 種類
    const cats = mediaData.categories;
    if (!cats.some(c => mediaCatKey(c) === mediaCatSel)) mediaCatSel = cats.length ? mediaCatKey(cats[0]) : "";
    $("#md-cats").innerHTML = cats.map(c => `<button type="button" data-cat="${MEDIA_ESC(mediaCatKey(c))}" class="${mediaCatKey(c) === mediaCatSel ? "on" : ""}">${MEDIA_ESC(c.name)}<small>${c.groups.reduce((n, g) => n + g.items.length, 0)}</small></button>`).join("");
    const cat = cats.find(c => mediaCatKey(c) === mediaCatSel);

    // グループ（チームなど）：名前のあるグループが2つ以上ある種類だけ出す
    const groups = cat ? cat.groups : [];
    if (!groups.some(g => g.folder === mediaGroupSel)) mediaGroupSel = groups.length ? groups[0].folder : "";
    const showGroups = groups.length > 1 || (groups.length === 1 && groups[0].name !== "");
    $("#md-groups").classList.toggle("hidden", !showGroups);
    $("#md-groups").innerHTML = groups.map(g => `<button type="button" data-group="${MEDIA_ESC(g.folder)}" class="${g.folder === mediaGroupSel ? "on" : ""}">${MEDIA_ESC(g.name || "（グループなし）")}<small>${g.items.length}</small></button>`).join("");
    const group = groups.find(g => g.folder === mediaGroupSel);
    // 追加・削除の行（フォルダの素材のタブだけ）
    const tgt = mediaAddTarget();
    const label = $("#md-add-label");
    label.textContent = mediaLoadError ? "素材の一覧を読めていないため、追加・削除はできません" : tgt ? `「${tgt.cat.name}」に追加${tgt.group && tgt.group.name ? `（グループ「${tgt.group.name}」へ）` : ""}` : mediaCatSel === "__fx" ? `演出動画は、システムの videos フォルダに入れます。いらない動画は、カードの右下の ✕ で削除できます（完全には消えません）` : `このタブは、ファイルを追加できません（反則・演出動画・バナー・ライブは、決まった場所の素材です）`;
    $$("#md-load-files, #md-load-folder").forEach(b => { b.classList.toggle("hidden", !tgt); });
    $("#md-del-group").classList.toggle("hidden", !(tgt && tgt.group && tgt.group.folder !== ""));
    $("#md-cams").classList.toggle("hidden", mediaCatSel !== "__live");
    renderCamSelects();

    // 一覧（カード）。サムネイルは画像と動画の最初のコマ
    const list = $("#md-list");
    if (!cat || !group || group.items.length === 0) {
        list.innerHTML = `<p class="note">${cat ? "この種類・グループには素材がありません。" : "素材がありません。"}<br>上の「＋ ファイルを追加」「＋ フォルダを追加」で、このPCのファイル・フォルダを選んで入れられます。<br>システムのフォルダの <b>media</b> の中に、<b>種類のフォルダ／グループのフォルダ／ファイル</b> の形で入れて、「⟳ 読み直す」を押してもかまいません（5秒ほどで自動でも更新されます）。</p>`;
    } else {
        list.innerHTML = group.items.map(it => {
            const thumb = it.kind === "control" ? `<span class="md-live-ph">${it.path === "banner:show" ? "バナー" : "得点板"}</span>`
                : it.kind === "image" ? `<img loading="lazy" src="${MEDIA_ENC(it.path)}" alt="">`
                : it.kind === "video" ? `<span class="md-live-ph">▶ 動画</span>`   // 一覧では動画を読み込まない（何本もあると重くなるため）
                : `<span class="md-live-ph">LIVE</span>`;
            return `<button type="button" class="md-card" data-path="${MEDIA_ESC(it.path)}" title="${MEDIA_ESC(it.label)}">
                <span class="md-thumb">${thumb}</span>
                <span class="md-cap">${it.no === null ? "" : `<b class="no">${String(it.no).padStart(2, "0")}</b>`}<span class="md-name">${MEDIA_ESC(it.label)}</span></span>
                <i class="md-pv-tag">PREVIEW</i><i class="md-pg-tag">ON AIR</i>
                ${(it.path.startsWith("media/") || it.path.startsWith("videos/")) ? `<span class="md-del" data-del="${MEDIA_ESC(it.path)}" data-label="${MEDIA_ESC(it.label)}" title="この素材を削除">✕</span>` : ""}
            </button>`;
        }).join("");
    }
    renderMediaAdmin();
}

// 状態（PREVIEW・いま出している素材・設定）を画面に反映する
// PREVIEW枠の、ライブ・バナー・得点板の案内（カメラを選び直したときも、すぐ直るように、描くたびに作り直す）
function pvLiveHtml(want) {
    const cams = state.media.cameras || {};
    const camLabel = k => `${k === "cam1" ? "カメラ1" : "カメラ2"}「${MEDIA_ESC((cams[k] || {}).label || "未選択")}」`;
    return want === "live:obs" ? "LIVE<br><small>OBSの映像が、中央の16:9に出ます</small>"
        : want === "live:cam1" ? `LIVE<br><small>${camLabel("cam1")}を、中央の16:9に出します</small>`
        : want === "live:cam2" ? `LIVE<br><small>${camLabel("cam2")}を、中央の16:9に出します</small>`
        : want === "live:cam12" ? `LIVE<br><small>${camLabel("cam1")}と${camLabel("cam2")}を、左右に並べて出します</small>`
        : want === "banner:show" ? "対戦バナー<br><small>TAKEで、対戦バナーを出します（①から）</small>"
        : "得点板に戻す<br><small>TAKEで、バナー・素材・反則・演出を全部下げます</small>";
}

function renderMediaAdmin() {
    if (!state || !state.media || !$("#md-admin")) return;
    const m = state.media;
    const pvInfo = m.preview ? mediaFind(m.preview) : null;
    const pgInfo = m.program ? mediaFind(m.program) : null;

    // PREVIEWが変わったら（TAKE後の自動送り・次へ・他の端末での操作）、その素材の種類・グループを開く
    if (mediaLastPreview !== m.preview) {
        mediaLastPreview = m.preview;
        if (pvInfo && (mediaCatKey(pvInfo.cat) !== mediaCatSel || pvInfo.group.folder !== mediaGroupSel)) {
            mediaCatSel = mediaCatKey(pvInfo.cat);
            mediaGroupSel = pvInfo.group.folder;
            buildMediaAdmin();
            return;
        }
    }

    // カードの目印
    $$("#md-list .md-card").forEach(c => {
        c.classList.toggle("pv", c.dataset.path === m.preview);
        c.classList.toggle("pg", c.dataset.path === m.program || c.dataset.path === state.penalty || (c.dataset.path === "banner:show" && state.banner.active));
    });
    $$("#md-cats button").forEach(b => {
        const cat = mediaData.categories.find(c => mediaCatKey(c) === b.dataset.cat);
        b.classList.toggle("pg", !!(pgInfo && cat && mediaCatKey(pgInfo.cat) === b.dataset.cat));
    });

    // PREVIEWの枠
    const sc = SCREENS[SCREEN];
    const pvBox = $("#md-pv");
    pvBox.style.aspectRatio = `${sc.w} / ${sc.h}`;
    const pvImg = $("#md-pv-img"), pvVid = $("#md-pv-video"), pvLive = $("#md-pv-live");
    const want = m.preview;
    if (pvBox.dataset.ref !== want) {
        pvBox.dataset.ref = want;
        pvImg.classList.add("hidden"); pvVid.classList.add("hidden"); pvLive.classList.add("hidden");
        pvImg.removeAttribute("src");
        pvVid.pause(); pvVid.removeAttribute("src"); pvVid.load();
        // 読み込めない素材を、黙って黒いままにしない（TAKEする前に気づけるように）
        const bad = () => { if (pvBox.dataset.ref === want) { pvBox.dataset.err = want; renderMediaAdmin(); } };
        pvImg.onerror = bad; pvVid.onerror = bad;
        if (want.startsWith("live:") || want === "banner:show" || want === "board:clear") {
            pvLive.classList.remove("hidden");
        }
        else if (want && /\.(mp4|webm|m4v)$/i.test(want)) { pvVid.src = MEDIA_ENC(want) + "#t=1"; pvVid.classList.remove("hidden"); }   // 自動で再生しない（重くなるため）。確かめたいときは、枠の再生ボタンを押す
        else if (want) { pvImg.src = MEDIA_ENC(want); pvImg.classList.remove("hidden"); }
    }
    if (want.startsWith("live:") || want === "banner:show" || want === "board:clear") pvLive.innerHTML = pvLiveHtml(want);
    $("#md-pv-empty").classList.toggle("hidden", !!want);
    const pvBad = !!want && pvBox.dataset.err === want;
    $("#md-pv-name").textContent = want ? (pvBad ? `この素材はPREVIEWに表示できません（${want}）。ファイルが壊れているか、対応していない形式かもしれません` : pvInfo ? pvInfo.item.label : `一覧に無い素材です（${want}）。「⟳ 読み直す」を押してください`) : "PREVIEWは空です。下の一覧から選んでください";
    $("#md-pv-name").classList.toggle("warn", !!want && (!pvInfo || pvBad));

    // 操作ボタン
    renderCamSelects();
    const sib = pvInfo ? pvInfo.group.items : [];
    const idx = pvInfo ? sib.findIndex(i => i.path === m.preview) : -1;
    $("#md-take").disabled = !want || !pvInfo;
    $("#md-prev").disabled = !pvInfo || idx <= 0;
    $("#md-next").disabled = !pvInfo || idx < 0 || idx >= sib.length - 1;
    $("#md-pos").textContent = pvInfo ? `${idx + 1} / ${sib.length}` : "";
    $("#md-clear").disabled = !m.program;
    $("#md-all").disabled = !(m.program || state.penalty || state.banner.active);
    $("#md-autonext").checked = m.autoNext;
    $("#md-loop").checked = m.loop;
    $("#md-dynamic").checked = m.dynamic;

    // いま出ている素材
    const onair = $("#md-onair");
    const penInfo = state.penalty ? mediaFind(state.penalty) : null;
    const nowParts = [m.program ? `素材：${pgInfo ? pgInfo.item.label : m.program}` : "", state.penalty ? `反則：${penInfo ? penInfo.item.label : state.penalty}` : "", state.banner.active ? "対戦バナー" : ""].filter(Boolean);
    onair.textContent = nowParts.length ? `ビジョンに表示中：${nowParts.join(" ／ ")}` : "何も重ねていません（得点板が見えています）";
    onair.classList.toggle("on", nowParts.length > 0);
    const top = $("#media-onair");
    top.classList.toggle("hidden", !m.program);
    top.textContent = m.program ? `● 素材 ON AIR：${pgInfo ? pgInfo.item.label : m.program}` : "";
    updateRemain();
}

// ---- ライブのカメラ（カメラ1・カメラ2）の選択 ----
// 「カメラの一覧を出す」で、このPCにつながっているカメラを調べて選べるようにする（カメラの使用の許可を聞かれる）。
// 選んだカメラは、番号（deviceId）と名前（label）を保存する。HDMI出力など別のブラウザでは、番号が違うことがあるので、名前でも探す
let camDevices = null;   // [{ deviceId, label }]。まだ調べていないときは null
function renderCamSelects() {
    if (!state || !state.media) return;
    ["cam1", "cam2"].forEach(k => {
        const sel = $(`#md-${k}`);
        if (!sel || document.activeElement === sel) return;
        const cur = state.media.cameras[k];
        const list = [{ deviceId: "", label: "（選んでいません）" }];
        (camDevices || []).forEach(d => list.push(d));
        // 保存してあるカメラが、調べた一覧に無いとき（まだ調べていない・つながっていない）は、保存してある名前で並べる
        if ((cur.deviceId || cur.label) && !list.some(d => d.deviceId === cur.deviceId && d.deviceId !== "")) list.push({ deviceId: cur.deviceId, label: `${cur.label || cur.deviceId}${camDevices ? "（見つかりません）" : ""}` });
        const html = list.map(d => `<option value="${MEDIA_ESC(d.deviceId)}">${MEDIA_ESC(d.label)}</option>`).join("");
        if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
        sel.value = cur.deviceId;
    });
}

async function listCameras() {
    const dev = navigator.mediaDevices;
    if (!dev || !dev.getUserMedia) throw new Error("このブラウザではカメラを調べられません（http://localhost で開いてください）");
    let note = "";
    try {
        const s = await dev.getUserMedia({ video: true, audio: false });   // 許可を求める（これをしないと、カメラの名前が分からない）
        s.getTracks().forEach(t => t.stop());
    } catch (e) {
        // 別のソフトがカメラを使っているときなどは、ここで失敗する。名前が分からないだけで、一覧は出せることがあるので、続けて、理由を知らせる
        note = `カメラの使用を確認できませんでした（${e.name}）。別のソフトがカメラを使っていないか、ブラウザの許可を確かめてください`;
    }
    camDevices = (await dev.enumerateDevices()).filter(d => d.kind === "videoinput").map(d => ({ deviceId: d.deviceId, label: d.label || "（名前が分かりません）" }));
    renderCamSelects();
    return { count: camDevices.length, note };
}

function setCamera(sel) {
    const k = sel.dataset.cam;
    const d = (camDevices || []).find(x => x.deviceId === sel.value);
    const cur = state.media.cameras[k];
    const label = sel.value === "" ? "" : (d ? d.label : cur.label);
    patch({ media: { cameras: { [k]: { deviceId: sel.value, label } } } });
}

// ---- 素材の読み込み（このPCのファイル・フォルダを選ぶ） ----
// 選んだファイルは、システムの media/4_読み込み/<グループ>/ に入り、素材の一覧に出る（あとは、ほかの素材と同じ PREVIEW→TAKE）。
// 表示画面（OBS・HDMI出力）は別のブラウザなので、ファイルをシステムに入れておく必要がある。すでにある素材は上書きしない
const MEDIA_IMPORT_RE = /\.(png|jpe?g|webp|mp4|webm|m4v)$/i;
let mediaImporting = false;
class MediaImportError extends Error {}   // サーバーが理由を返した失敗（その理由を、そのまま画面に出す）
// ---- 素材の追加先・削除 ----
// いま開いているタブ（種類）が、フォルダの素材のタブなら、そこへ追加できる。反則・演出動画・バナー・ライブは、ファイルを入れる場所ではないので追加できない
function mediaAddTarget() {
    const cat = mediaData.categories.find(c => mediaCatKey(c) === mediaCatSel);
    if (!cat || cat.virtual || !cat.folder) return null;
    const group = cat.groups.find(g => g.folder === mediaGroupSel);
    return { cat, group: group || null };
}

// 削除：完全には消さず、サーバーが data\media_deleted に移す。いまビジョンに出している素材は、サーバーが断る
async function deleteMedia(query, what, dir = "media") {
    if (!confirm(`${what}を削除しますか？\n\n完全には消えません。システムの「data\\media_deleted」フォルダに移されます（戻すときは、そこから ${dir} フォルダへ戻します）。`)) return;
    try {
        const res = await fetch(`/api/media/delete?${query}`, { method: "POST" });
        let body = null;
        try { body = await res.json(); } catch (e) { /* 下で知らせる */ }
        if (!body) throw new MediaImportError("サーバーの返事を読み取れませんでした");
        if (!res.ok) throw new MediaImportError(body.error || "サーバーが受け付けませんでした");
        if (body.warning) showError(`${what}を削除しました（data\\media_deleted に移しました）が、注意：${body.warning}`);
        else showInfo(`${what}を削除しました（data\\media_deleted に移しました）`);
    } catch (e) {
        if (!(e instanceof MediaImportError)) console.error("素材の削除に失敗", e);
        showError(`削除できませんでした：${e instanceof MediaImportError ? e.message : "サーバーにつながりませんでした"}`);
    }
    await loadMedia();
}

async function importMediaFiles(fileList, group, cat) {
    if (mediaImporting) { showError("読み込み中です。終わってから、もう一度選んでください"); return; }
    const all = [...fileList];
    const ok = all.filter(f => MEDIA_IMPORT_RE.test(f.name) && !f.name.startsWith("."));
    const skipped = all.length - ok.length;
    if (!ok.length) { showError(all.length ? "動画・画像（MP4・WEBM・M4V・PNG・JPEG・WEBP）が見つかりませんでした" : "ファイルが選ばれていません"); return; }
    mediaImporting = true;
    const st = $("#md-load-status");
    $$("#md-load-files, #md-load-folder").forEach(b => { b.disabled = true; });
    let done = 0, reused = 0, firstPath = "";
    const failed = [];
    try {
        for (const f of ok) {
            st.textContent = `読み込み中 ${done + failed.length + 1}/${ok.length}：${f.name}`;
            // 返事が止まったままにならないよう、大きさに応じた時間（60秒＋1MBあたり3秒）で切る
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 60000 + (f.size / 1048576) * 3000);
            try {
                const res = await fetch(`/api/media/upload?cat=${encodeURIComponent(cat)}&group=${encodeURIComponent(group)}&filename=${encodeURIComponent(f.name)}`, { method: "POST", body: f, signal: ac.signal });
                let body = null;
                try { body = await res.json(); } catch (e) { /* 下で、返事が読めなかったことを知らせる */ }
                if (!body) throw new MediaImportError("サーバーの返事を読み取れませんでした");
                if (!res.ok) throw new MediaImportError(body.error || "サーバーが受け付けませんでした");
                done++;
                if (body.reused) reused++;
                if (!firstPath) firstPath = body.path;
            } catch (e) {
                // サーバーが理由を返したものはそのまま、それ以外（通信の失敗・時間切れ）は、日本語に直して知らせる（詳しくはコンソールに残す）
                if (!(e instanceof MediaImportError)) console.error("素材の読み込みに失敗", f.name, e);
                failed.push(`${f.name}（${e instanceof MediaImportError ? e.message : e.name === "AbortError" ? "時間がかかりすぎたため止めました" : "サーバーにつながりませんでした"}）`);
            } finally {
                clearTimeout(timer);
            }
        }
    } finally {
        mediaImporting = false;
        $$("#md-load-files, #md-load-folder").forEach(b => { b.disabled = false; });
    }
    const parts = [`${done}件を読み込みました`];
    // グループ名に使えない文字などで、名前が変わったときは知らせる
    const savedParts = firstPath ? firstPath.split("/") : [];
    const savedGroup = savedParts.length === 4 ? savedParts[2] : "";
    if (savedGroup && savedGroup !== group) parts.push(`グループの名前は「${savedGroup}」になりました`);
    if (reused) parts.push(`うち${reused}件は、中身が同じものが読み込み済みでした`);
    if (skipped) parts.push(`対応していない形式の${skipped}件は読み込んでいません`);
    if (failed.length) parts.push(`読み込めなかった${failed.length}件：${failed.join("、")}`);
    st.textContent = parts.join("。");
    if (failed.length) showError(`読み込めなかったものがあります：${failed.join("、")}`);
    else showInfo(parts.join("。"));
    await loadMedia();
    // 読み込んだグループを開く（ビジョンにも、PREVIEWにも、何も出ない）
    const hit = firstPath ? mediaFind(firstPath) : null;
    if (hit) { mediaCatSel = mediaCatKey(hit.cat); mediaGroupSel = hit.group.folder; buildMediaAdmin(); }
}

// ---- 流れている動画の残り秒数 ----
// 素材の動画：サーバーに記録された「出し始めた時刻」と、動画の長さから計算する（表示画面も、同じ時刻を基準に位置を合わせている）
// 演出動画（TD・FG）：サーバーからの「流す」合図を受けた時刻から数える（時刻は状態に残らないので、管理画面を開き直す前に流れたものは出ない）
// どちらも、表示画面が動画を読み込むのに掛かった時間（目安：1秒未満）の分だけ、実際より早く「0」になる
const VID_RE = /\.(mp4|webm|m4v)$/i;
const VID_DUR_RETRY_MS = 10000;  // 長さを読めなかったとき・読み込みが終わらないとき、この時間のあとに調べ直す
const vidDurCache = new Map();   // 動画のURL → { v: 長さ（秒）／ "loading" ／ "ng"（読めなかった）, t: そうなった時刻 }
let vidEffect = null;            // 流れている演出動画 { label, url, start }。url は、横長版の有無を調べたあとに入る
let vidSkew = 0;                 // サーバーの時計 − この管理画面の時計（ミリ秒）。素材の動画の「出し始めた時刻」はサーバーの時計なので、ずれを測って直す

function vidDuration(url) {
    const c = vidDurCache.get(url);
    if (c && (typeof c.v === "number" || Date.now() - c.t < VID_DUR_RETRY_MS)) return c.v;
    // 未調査／「読めなかった」から10秒たった／「調べています」のまま10秒たった：調べ直す（コピー途中のファイルや、差し替えた動画に対応）
    const entry = { v: "loading", t: Date.now() };
    vidDurCache.set(url, entry);
    const el = document.createElement("video");
    el.preload = "metadata";
    el.muted = true;
    let timer = null;
    const done = (r, why) => {
        clearTimeout(timer);
        if (why) console.error("動画の長さを調べられません", url, why);
        el.onloadedmetadata = null; el.onerror = null;
        if (vidDurCache.get(url) === entry) { entry.v = r; entry.t = Date.now(); }
        el.removeAttribute("src"); el.load();   // 調べ終えたら、読み込みをやめる（同時接続を使いきらないように）
    };
    el.onloadedmetadata = () => Number.isFinite(el.duration) && el.duration > 0 ? done(el.duration) : done("ng", "長さが分かりません");
    el.onerror = () => done("ng", "読み込みに失敗");
    timer = setTimeout(() => done("ng", "10秒以内に読み込めませんでした"), VID_DUR_RETRY_MS);
    el.src = url;
    return entry.v;
}

// サーバーの時計との差を測る（往復の真ん中の時刻で比べる）。別のPC・タブレットの管理画面でも、残り秒数がずれないように
async function vidSyncClock() {
    try {
        const t0 = Date.now();
        const r = await fetch("/api/time", { cache: "no-store" });
        const t1 = Date.now();
        const b = await r.json();
        if (!r.ok || !Number.isFinite(b.now)) throw new Error(`HTTP ${r.status}`);
        vidSkew = b.now - (t0 + t1) / 2;
    } catch (e) {
        console.error("サーバーの時計との差を測れませんでした（残り秒数が、ずれることがあります）", e);
    }
}

async function vidEffectStart(effect) {
    const mine = vidEffect = { label: effect.label, url: null, start: Date.now() };
    let url = MEDIA_ENC(effect.video);
    if (SCREEN !== "1920x1080") {   // 横長の画面では、横長版があれば、表示画面もそちらを流す
        const wide = MEDIA_ENC(effect.video.replace(/^videos\//, "videos/wide/"));
        try {
            const r = await fetch(wide, { headers: { Range: "bytes=0-0" } });
            if (r.ok) url = wide;
        } catch (e) {
            console.error("横長版の動画を確認できません", e);
        }
    }
    if (vidEffect === mine) mine.url = url;
}

const vidFmt = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function updateRemain() {
    const box = $("#md-remain"), pill = $("#vid-remain");
    if (!box || !pill || !state || !state.media) return;
    const m = state.media;
    let cur = null;
    // skew：演出動画の開始時刻は、この管理画面の時計で記録したもの（ずれなし）。素材の動画は、サーバーの時計なので、差を足す
    if (vidEffect) cur = { name: `演出動画：${vidEffect.label}`, url: vidEffect.url, start: vidEffect.start, loop: false, skew: 0 };
    else if (m.program && VID_RE.test(m.program)) {
        const info = mediaFind(m.program);
        cur = { name: `素材：${info ? info.item.label : m.program}`, url: MEDIA_ENC(m.program), start: m.startedAt, loop: m.loop, skew: vidSkew, ref: m.program };
    }
    if (!cur) { box.classList.add("idle"); box.classList.remove("urgent"); pill.classList.add("hidden"); return; }

    const dur = cur.url ? vidDuration(cur.url) : "loading";
    const elapsed = (Date.now() + cur.skew - cur.start) / 1000;
    // 演出動画は、止める合図が来ない（自然に終わる）ので、長さを読めないまま2分たったら、表示をしまう
    if (vidEffect && typeof dur !== "number" && elapsed > 120) { vidEffect = null; updateRemain(); return; }
    let text, ratio = 0, urgent = false;
    if (dur === "ng") text = "残り時間が分かりません（動画の長さを読めませんでした）";
    else if (dur === "loading") text = "残り時間を調べています…";
    else if (cur.loop) { text = "くり返し再生中"; ratio = (typeof mediaLoopPosition === "function" ? mediaLoopPosition(cur.ref, elapsed, dur) : elapsed % dur) / dur; }   // ロゴ動画は、導入のあと、区間（js/media_loops.js）をくり返す
    else {
        const rem = dur - elapsed;
        if (rem <= 0) {
            text = cur.ref && /^media\/1_選手紹介\//.test(cur.ref) ? "最後の絵を表示中（素材を下げるまで出ます）" : "終了";   // 選手紹介は、終わっても最後の絵が出続ける（js/scoreboard.js の MD_HOLD_RE）
            ratio = 1;
            if (vidEffect && rem < -1.5) { vidEffect = null; }   // 演出動画は、終わったら表示をしまう
        } else {
            text = `残り ${vidFmt(Math.ceil(rem))}`;
            ratio = elapsed / dur;
            urgent = rem <= 5;
        }
    }
    box.classList.remove("idle");
    box.classList.toggle("urgent", urgent);
    $("#md-remain-name").textContent = cur.name;
    $("#md-remain-time").textContent = text;
    $("#md-remain-fill").style.width = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
    pill.classList.remove("hidden");
    pill.classList.toggle("urgent", urgent);
    pill.textContent = `▶ ${text}`;
    pill.title = cur.name;
}

function mediaTake() {
    if (!requireState()) return;
    if (Date.now() < mediaTakeLockUntil) return;   // 連打で2枚進まないように
    mediaTakeLockUntil = Date.now() + 500;
    control("mediaTake");
}

function bindMediaEvents() {
    const box = $("#md-admin");
    // 種類・グループの切り替え（見ているだけで、ビジョンには何も出ない）
    $("#md-cats").addEventListener("click", e => {
        const b = e.target.closest("[data-cat]");
        if (!b) return;
        mediaCatSel = b.dataset.cat;
        mediaGroupSel = "";
        buildMediaAdmin();
    });
    $("#md-groups").addEventListener("click", e => {
        const b = e.target.closest("[data-group]");
        if (!b) return;
        mediaGroupSel = b.dataset.group;
        buildMediaAdmin();
    });
    // 一覧を押す＝PREVIEWに入れるだけ
    $("#md-list").addEventListener("click", e => {
        const del = e.target.closest("[data-del]");
        if (del) { e.stopPropagation(); deleteMedia(`path=${encodeURIComponent(del.dataset.del)}`, `「${del.dataset.label}」`, del.dataset.del.startsWith("videos/") ? "videos" : "media"); return; }
        const c = e.target.closest("[data-path]");
        if (!c) return;
        if (!requireState()) return;
        control("mediaPreview", { val: c.dataset.path });
        c.blur();
    });
    $("#md-take").addEventListener("click", e => { mediaTake(); e.currentTarget.blur(); });
    $("#md-next").addEventListener("click", e => { control("mediaNext"); e.currentTarget.blur(); });
    $("#md-prev").addEventListener("click", e => { control("mediaPrev"); e.currentTarget.blur(); });
    $("#md-clear").addEventListener("click", e => { control("mediaClear"); e.currentTarget.blur(); });
    $("#md-all").addEventListener("click", e => { control("mediaTake", { val: "board:clear" }); e.currentTarget.blur(); });
    // 切り替えではなく、チェックの状態そのものを送る（2台の管理画面でほぼ同時に押しても、元に戻らないように）
    $("#md-autonext").addEventListener("change", e => { control("mediaSetAutoNext", { val: String(e.target.checked) }); e.target.blur(); });
    $("#md-dynamic").addEventListener("change", e => { control("mediaSetDynamic", { val: String(e.target.checked) }); e.target.blur(); });
    $("#md-loop").addEventListener("change", e => { control("mediaSetLoop", { val: String(e.target.checked) }); e.target.blur(); });
    $("#md-cam-list").addEventListener("click", async e => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
            const r = await listCameras();
            if (r.note) showError(r.note);
            else showInfo(r.count ? `カメラが${r.count}台、見つかりました` : "カメラが見つかりません。つながっているか確かめてください");
        } catch (err) {
            showError(err.message);
        } finally {
            b.disabled = false;
        }
    });
    $$("#md-cam1, #md-cam2").forEach(sel => sel.addEventListener("change", () => { setCamera(sel); sel.blur(); }));
    setInterval(updateRemain, 200);   // 残り秒数の表示を、0.2秒ごとに更新する
    vidSyncClock();
    setInterval(vidSyncClock, 60000); // サーバーの時計との差は、1分ごとに測り直す
    $("#md-load-files").addEventListener("click", () => { mediaPendingTarget = mediaAddTarget(); $("#md-file-input").value = ""; $("#md-file-input").click(); });
    $("#md-load-folder").addEventListener("click", () => { mediaPendingTarget = mediaAddTarget(); $("#md-folder-input").value = ""; $("#md-folder-input").click(); });
    // ファイルを追加：いま開いているタブの、いま開いているグループへ（グループが無いときは、タブの直下へ）
    $("#md-file-input").addEventListener("change", e => {
        const t = mediaPendingTarget || mediaAddTarget();
        mediaPendingTarget = null;
        if (!t) { showError("このタブには、ファイルを追加できません"); return; }
        importMediaFiles(e.target.files, t.group ? t.group.folder : "", t.cat.folder);
    });
    // フォルダを追加：いま開いているタブに、新しいグループとして（グループの名前は、選んだフォルダの名前。中のフォルダのファイルも、同じグループに入れる）
    $("#md-folder-input").addEventListener("change", e => {
        const t = mediaPendingTarget || mediaAddTarget();
        mediaPendingTarget = null;
        if (!t) { showError("このタブには、フォルダを追加できません"); return; }
        const files = e.target.files;
        const top = files.length && files[0].webkitRelativePath ? files[0].webkitRelativePath.split("/")[0] : "";
        importMediaFiles(files, top || "フォルダ", t.cat.folder);
    });
    $("#md-del-group").addEventListener("click", () => {
        const t = mediaAddTarget();
        if (!t || !t.group || t.group.folder === "") { showError("削除するグループを開いてください"); return; }
        deleteMedia(`cat=${encodeURIComponent(t.cat.folder)}&group=${encodeURIComponent(t.group.folder)}`, `グループ「${t.group.name}」（素材${t.group.items.length}件）`);
    });
    $("#md-reload").addEventListener("click", () => {
        loadMedia().then(() => mediaLoadError ? showError(mediaLoadError) : showInfo("素材の一覧を読み直しました"));
    });
    // キー操作（素材出しのタブを開いているとき、入力欄にいないときだけ）
    document.addEventListener("keydown", e => {
        if (box.closest(".hidden") || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t && ((t.tagName === "INPUT" && t.type !== "checkbox") || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        if (e.repeat && [" ", "Enter", "ArrowRight", "ArrowLeft"].includes(e.key)) { e.preventDefault(); return; }   // 押しっぱなしで、次々に進まないように
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); mediaTake(); }
        else if (e.key === "ArrowRight") { e.preventDefault(); control("mediaNext"); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); control("mediaPrev"); }
    });
}

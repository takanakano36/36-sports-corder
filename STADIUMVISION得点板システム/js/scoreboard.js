/* ==========================================================================
   スタジアムビジョン得点板 - 表示画面
   サーバー(/events)から届いた状態をそのまま画面に反映する
   ========================================================================== */

// ファイルをダブルクリックで開いた場合（file://）や、OBSの「ローカルファイル」で開いた場合
// （http://absolute/...）はサーバーと通信できないため、サーバー経由の正しいアドレスに切り替える
if (location.protocol === "file:" || location.hostname === "absolute") {
    location.replace("http://localhost:3006/scoreboard.html");
}

const PERIOD_LABELS = ["1Q", "2Q", "3Q", "4Q", "OT"];

// 画面の大きさ（?screen=…）。指定が無ければ今まで通りの 1920×1080。
//   1500x420 … 神戸ユニバーなどの横長ビジョン（約32:9）。配置を横長用に組み直し、動画・反則は横長版を優先する
// nameMax：チーム名に使える最大の横幅（これを超える名前は横幅だけ縮める）／logoBase：バナーのロゴの基準の大きさ
// univMax・tnMax・venueMax：バナーの大学名・大会名・会場の最大の横幅
const LAYOUTS = {
    "1920x1080": { w: 1920, h: 1080, wide: false, nameMax: 440, logoBase: 380, univMax: 760, tnMax: 1800, venueMax: 760 },
    "1500x420": { w: 1500, h: 420, wide: true, nameMax: 330, logoBase: 170, univMax: 560, tnMax: 1400, venueMax: 480 }
};

const board = document.getElementById("board");
let state = null;
// 管理画面のプレビュー（?preview=1）では、演出動画を音なしで流す
const IS_PREVIEW = new URLSearchParams(location.search).has("preview");

// 指定なしは標準(1920x1080)。指定があるのに空や知らない値のときは、黙って標準にせず止める
const SCREEN_RAW = new URLSearchParams(location.search).get("screen");
const SCREEN_PARAM = SCREEN_RAW === null ? "1920x1080" : SCREEN_RAW;
const LAYOUT = LAYOUTS[SCREEN_PARAM];
if (!LAYOUT) {
    // 知らない大きさを指定されたときは、黙って16:9で出さず、何も映さずに管理画面へ知らせて止める
    const msg = `表示画面の大きさの指定が正しくありません（${SCREEN_PARAM}）。使えるのは ${Object.keys(LAYOUTS).join(" / ")} です`;
    console.error(msg);
    if (!IS_PREVIEW) {
        fetch("/api/notice", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: msg })
        }).catch(() => {});
    }
    throw new Error(msg);
}
const BOARD_W = LAYOUT.w;
const BOARD_H = LAYOUT.h;
if (LAYOUT.wide) board.classList.add("wide");
// ?only=banner：対戦バナー専用（OBSでシーンを分けたいとき用）。「バナーを出す」を押さなくても常にバナーを出す。演出動画（TD・FG）も流す（会場の得点盤を使い、バナーだけを出す会場で、管理画面から演出動画を流すため）
const ONLY_BANNER = new URLSearchParams(location.search).get("only") === "banner";
if (ONLY_BANNER) board.classList.add("only-banner");

// --------------------------------------------------------------------------
// ウィンドウの大きさに合わせて 1920×1080 の画面を拡大・縮小（上下左右は黒で余白）
// --------------------------------------------------------------------------
function fitToWindow() {
    const s = Math.min(window.innerWidth / BOARD_W, window.innerHeight / BOARD_H);
    const x = (window.innerWidth - BOARD_W * s) / 2;
    const y = (window.innerHeight - BOARD_H * s) / 2;
    board.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
}

// --------------------------------------------------------------------------
// チームカラーから、グラデーション用の明るい色・暗い色を作る
// （2色を割合で混ぜる。OBSの古いブラウザでも動くようJSで計算する）
// --------------------------------------------------------------------------
function mixHex(hex, withHex, ratio) {
    const a = hex.match(/[0-9a-f]{2}/gi).map(h => parseInt(h, 16));
    const b = withHex.match(/[0-9a-f]{2}/gi).map(h => parseInt(h, 16));
    return "#" + a.map((v, i) => Math.round(v * (1 - ratio) + b[i] * ratio).toString(16).padStart(2, "0")).join("");
}

function setTeamColor(prefix, hex) {
    board.style.setProperty(`--${prefix}-light`, mixHex(hex, "#ffffff", 0.18));
    board.style.setProperty(`--${prefix}`, hex);
    board.style.setProperty(`--${prefix}-dark`, mixHex(hex, "#000000", 0.45));
}

// --------------------------------------------------------------------------
// 長いチーム名は、文字の高さはそのままで横幅だけ縮める
// --------------------------------------------------------------------------
function fitName(el) {
    el.style.transform = "";
    el.style.marginRight = "";
    const w = el.offsetWidth;
    if (w > LAYOUT.nameMax) {
        const r = LAYOUT.nameMax / w;
        if (LAYOUT.wide) {
            // 横長は、名前の枠が列の中央に置かれる（はみ出しは両側）ので、中央を基準に縮めるだけでよい
            el.style.transform = `scaleX(${r})`;
        } else {
            // 1920×1080は左を基準に縮めるので、空いた分の余白を詰める
            el.style.transform = `scaleX(${r})`;
            el.style.marginRight = `${-(w * (1 - r))}px`;
        }
    }
}

// ロゴの形に沿って縁取りを付ける（上下左右に同じ色の影をずらして重ねる）＋黒い影で少し浮かせる
function setOutline(img, outline) {
    const w = outline.width;
    const c = outline.color;
    const ring = w > 0
        ? `drop-shadow(${w}px 0 0 ${c}) drop-shadow(-${w}px 0 0 ${c}) drop-shadow(0 ${w}px 0 ${c}) drop-shadow(0 -${w}px 0 ${c}) `
        : "";
    img.style.filter = `${ring}drop-shadow(0 8px 14px rgba(0,0,0,.45))`;
}

function setLogo(imgs, src) {
    imgs.forEach(img => {
        if (src) {
            if (img.getAttribute("src") !== src) img.src = src;
            img.classList.remove("hidden");
        } else {
            img.removeAttribute("src");
            img.classList.add("hidden");
        }
    });
}

const total = (q, period) => q.slice(0, period).reduce((s, v) => s + v, 0);

function render() {
    if (!state) return;
    const s = state;

    document.getElementById("tournament").textContent = s.tournament;

    ["home", "away"].forEach(side => {
        const t = s[side];
        setTeamColor(side === "home" ? "hc" : "ac", t.color);
        setLogo([document.getElementById(`logo-${side}`), document.getElementById(`wm-${side}`)], t.logo);
        setOutline(document.getElementById(`logo-${side}`), t.outline);
        const nameEl = document.getElementById(`name-${side}`);
        nameEl.textContent = t.name;
        fitName(nameEl);
        document.getElementById(`score-${side}`).textContent = total(t.q, s.period);
        document.getElementById(`to-${side}`).innerHTML =
            [0, 1, 2].map(i => `<i class="${i < t.to ? "on" : ""}"></i>`).join("");
        document.getElementById(`poss-${side}`).classList.toggle("off", s.possession !== side);
    });

    // Q別得点：まだ始まっていないQは空欄、OTの行はOTになった時だけ出す
    let html = "";
    PERIOD_LABELS.forEach((label, i) => {
        if (i === 4 && s.period !== 5) return;
        const played = i + 1 <= s.period;
        html += `<tr class="${i + 1 === s.period ? "cur" : ""}">` +
            `<td class="qs">${played ? s.home.q[i] : ""}</td>` +
            `<td class="ql">${label}</td>` +
            `<td class="qs">${played ? s.away.q[i] : ""}</td></tr>`;
    });
    html += `<tr class="total"><td class="qs">${total(s.home.q, s.period)}</td><td class="ql">TOTAL</td><td class="qs">${total(s.away.q, s.period)}</td></tr>`;
    document.getElementById("qtable").innerHTML = html;

    // ダウン＆BALL ON（それぞれ表示・非表示を選べる。両方非表示なら帯ごと消す）
    const downLabel = ["1st", "2nd", "3rd", "4th"][s.down - 1];
    document.getElementById("down").textContent = `${downLabel} & ${s.togo}`;
    document.getElementById("ballon").textContent = s.ballOn;
    document.getElementById("down").classList.toggle("hidden", !s.showDown);
    document.getElementById("ball").classList.toggle("hidden", !s.showBall);
    document.getElementById("dd-sep").classList.toggle("hidden", !(s.showDown && s.showBall));
    document.getElementById("ddbar").classList.toggle("hidden", !s.showDown && !s.showBall);

    renderBanner(s);
    board.classList.remove("waiting");
}

// --------------------------------------------------------------------------
// 対戦バナー：登録した対戦を①②①②…の順に、決めた秒数ごとに切り替えて出す
// 切り替えは「出し始めた時刻」から計算するので、HDMI・OBSなど複数の表示画面でそろう
// --------------------------------------------------------------------------
const bn = document.getElementById("bn");
const DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
let bnTimer = null;
let bnShownKey = "";   // いま出している対戦（変わったときだけアニメーションをやり直す）

// 文字の高さはそのままで、はみ出す分だけ横幅を縮める
function fitWidthCenter(el, maxW) {
    el.style.transform = "";
    const w = el.offsetWidth;
    if (w > maxW) el.style.transform = `scaleX(${maxW / w})`;
}

function setBannerTeam(side, t) {
    const prefix = side === "home" ? "bh" : "ba";
    bn.style.setProperty(`--${prefix}-light`, mixHex(t.color, "#ffffff", 0.18));
    bn.style.setProperty(`--${prefix}`, t.color);
    bn.style.setProperty(`--${prefix}-dark`, mixHex(t.color, "#000000", 0.45));
    const logo = document.getElementById(`bn-logo-${side}`);
    setLogo([logo, document.getElementById(`bn-wm-${side}`)], t.logo);
    setOutline(logo, t.outline);
    // ロゴの大きさ：幅と高さを変え、増えた分は余白を詰めて、名前などの位置は動かさない
    // （古いブラウザでも効くよう、新しい指定の scale は使わない）
    const size = LAYOUT.logoBase * t.logoScale / 100;
    const gap = (LAYOUT.logoBase - size) / 2;
    logo.style.width = `${size}px`;
    logo.style.height = `${size}px`;
    logo.style.margin = `${gap}px ${gap}px`;
    const univ = document.getElementById(`bn-univ-${side}`);
    // 縮める指定は、中の span に付ける（.univ 自身には出現の動き（transform）が付いており、縮める指定を上書きしてしまうため）
    univ.textContent = "";
    const univText = document.createElement("span");
    univText.textContent = t.name;
    univ.appendChild(univText);
    fitWidthCenter(univText, LAYOUT.univMax);
    const nick = document.getElementById(`bn-nick-${side}`);
    nick.textContent = t.nick;
}

function renderBanner(s) {
    clearTimeout(bnTimer);
    const b = s.banner;
    const active = ONLY_BANNER || b.active;
    // 「表示する」にチェックの入った対戦だけを、上から順に切り替えて出す
    const list = b.matches.filter(m => m.show);
    if (!active || list.length === 0) {
        bn.classList.add("hidden");
        bn.classList.remove("play");
        bnShownKey = "";
        return;
    }
    const period = b.interval * 1000;
    const elapsed = Math.max(0, Date.now() - b.startedAt);
    const index = Math.floor(elapsed / period) % list.length;
    const m = list[index];

    // 幅を測るので、先に表示状態にする（hidden のままだと幅が0になり、長い名前が縮まない）
    bn.classList.remove("hidden");

    // 大会名（得点板と共通）・リーグロゴ
    const tn = document.getElementById("bn-tn");
    tn.innerHTML = "";
    const tnText = document.createElement("span");
    tnText.textContent = s.tournament;
    tn.appendChild(tnText);
    tn.classList.toggle("hidden", !s.tournament);
    bn.classList.toggle("no-tn", !s.tournament);
    if (s.tournament) fitWidthCenter(tnText, LAYOUT.tnMax);
    const league = document.getElementById("bn-league");
    league.classList.toggle("hidden", !b.leagueLogo);
    setLogo([document.getElementById("bn-league-img")], b.leagueLogo);

    setBannerTeam("home", m.home);
    setBannerTeam("away", m.away);

    // フッター：日付（曜日は日付から計算）・会場・キックオフ。入力の無い項目は出さない
    bn.classList.toggle("no-footer", !b.footer);
    let dateText = "", dowText = "";
    if (b.date) {
        const [y, mo, d] = b.date.split("-").map(Number);
        dateText = `${y}.${mo}.${d}`;
        dowText = DOW[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
    }
    document.getElementById("bn-date").textContent = dateText;
    document.getElementById("bn-dow").textContent = dowText;
    document.getElementById("bn-cell-date").classList.toggle("hidden", !b.date);
    const venue = document.getElementById("bn-venue");
    venue.textContent = b.venue;
    document.getElementById("bn-cell-venue").classList.toggle("hidden", !b.venue);
    document.getElementById("bn-ko").textContent = m.kickoff;
    document.getElementById("bn-cell-ko").classList.toggle("hidden", !m.kickoff);
    document.getElementById("bn-info").classList.toggle("empty", !b.date && !b.venue && !m.kickoff);
    if (b.venue) fitWidthCenter(venue, LAYOUT.venueMax);

    bn.classList.remove("hidden");
    const key = `${b.startedAt}:${index}:${m.id}`;
    if (key !== bnShownKey) {
        // 出し始めたとき・次の対戦に切り替わったときは、アニメーションを最初から流す
        bnShownKey = key;
        bn.classList.remove("play");
        void bn.offsetWidth;
        bn.classList.add("play");
    }
    // 次の対戦へ切り替える時刻に、もう一度描き直す
    const wait = period - (elapsed % period);
    bnTimer = setTimeout(() => renderBanner(state), wait + 20);
}

// --------------------------------------------------------------------------
// サーバーとの接続（切れても自動で再接続。切れている間は最後の表示を保つ）
// --------------------------------------------------------------------------
function connect() {
    const es = new EventSource("/events");
    es.addEventListener("UPDATE_STATE", ev => {
        state = JSON.parse(ev.data);
        render();
        renderPenalty(state.penalty);
        renderMedia(state.media);
    });
    es.addEventListener("PLAY_EFFECT", ev => playEffect(JSON.parse(ev.data)));
    // 「止める」のときだけ番号を進める（動画が終わった合図で進めると、次の演出を選んでいる最中のものまで消えてしまうため）
    es.addEventListener("STOP_EFFECT", () => { fxToken++; endEffect(); });
    es.onerror = () => console.warn("サーバーとの接続が切れました。自動で再接続します。");
}

// --------------------------------------------------------------------------
// 反則の画像：管理画面のボタンで全画面に出す。画像を読み込み終えてから出すので、途中まで描かれた絵は映らない
// （得点板の表示画面にも、対戦バナー専用の表示画面にも出る）
// --------------------------------------------------------------------------
const pen = document.getElementById("pen");
const penImg = document.getElementById("pen-img");
let penShowing = "";   // いま出している（出そうとしている）画像
let penHideTimer = null;
let penToken = 0;      // 同じ反則を「出す→消す→出す」と素早く押したとき、古い読み込みの結果を捨てるための番号

function renderPenalty(src) {
    if (src === penShowing) return;
    penShowing = src;
    const token = ++penToken;
    clearTimeout(penHideTimer);
    if (!src) {
        pen.classList.remove("show");
        penHideTimer = setTimeout(() => { pen.classList.add("hidden"); penImg.removeAttribute("src"); }, 320);
        return;
    }
    // 横長モードでは penalties/wide/ の同じ名前の画像（横長版）を先に探す。
    // 無いときは16:9の画像をそのまま中央に出し、管理画面に知らせる（黙って切り替えない）
    const candidates = LAYOUT.wide ? [src.replace(/^penalties\//, "penalties/wide/"), src] : [src];
    const load = i => {
        const img = new Image();
        img.onload = () => {
            if (penShowing !== src || token !== penToken) return;   // 読み込み中に別の反則が押された・消された
            penImg.src = candidates[i];
            pen.classList.remove("hidden");
            void pen.offsetWidth;             // 表示の準備を確定させてから出す（ふわっと出す動きのため）
            pen.classList.add("show");
            if (i > 0) notice(`横長の反則画像がないため、16:9の画像をそのまま出しました（${src}）`);
        };
        img.onerror = () => {
            if (penShowing !== src || token !== penToken) return;
            if (i + 1 < candidates.length) return load(i + 1);
            // 前の反則が出たままにならないよう、消して得点板に戻してから知らせる
            pen.classList.remove("show");
            penHideTimer = setTimeout(() => { pen.classList.add("hidden"); penImg.removeAttribute("src"); }, 320);
            notice(`反則の画像を読み込めませんでした（${src}）。ビジョンは得点板に戻しました`);
        };
        img.src = candidates[i];
    };
    load(0);
}

// --------------------------------------------------------------------------
// 素材出し（選手紹介スライド・次戦告知・VTR・ロゴ動画・ライブ）：管理画面で TAKE した素材を、全画面で出す
// ・画像は読み込み終えてから出す（途中まで描かれた絵は映らない）。次の画像へは、ふわっと切り替える
// ・動画は再生が始まってから出す。出し始めた時刻から再生位置を合わせるので、開き直した画面でも途中から合う
// ・画面と形が違う素材（16:9の動画など）は、黒い余白を付けて中央に出す
// ・出せなかったときは、前の素材を出したままにせず、下げて管理画面に知らせる
// ・動画が終わったら（くり返しでなければ）、サーバーに合図を送って下げる（バナー・得点板に戻る）。管理画面のプレビューは合図を送らない
// --------------------------------------------------------------------------
const md = document.getElementById("md");
const mdImgs = [document.getElementById("md-img-a"), document.getElementById("md-img-b")];
const mdVideo = document.getElementById("md-video");
const MD_LIVE = "live:obs";
const MD_LIVES = [MD_LIVE, "live:cam1", "live:cam2", "live:cam12"];
const mdCams = [document.getElementById("md-cam-1"), document.getElementById("md-cam-2")];
const mdCamStreams = {};   // カメラの開いた結果（deviceId|名前 → Promise<MediaStream>）。出している間は開いたままにする
// ライブの穴（後ろを透明にして、OBSの映像を見せる）は、OBSに入れるアドレスに付く ?obs=1 のときだけ。
// OBS以外（HDMI出力・表示画面を開く）で透明にすると、ブラウザが白で塗ってしまうため、黒のままにする
const MD_OBS = new URLSearchParams(location.search).has("obs");
const mdUrl = p => p.split("/").map(encodeURIComponent).join("/");   // ファイル名の「#」「%」「?」などでも読み込めるように
let mdLoadTimer = null;
const mdFx = document.getElementById("md-fx");
const mdFlash = document.getElementById("md-flash");
let mdDyn = null;   // 動いている「勢いのある切り替え」（{ raf, back }）
const MD_VIDEO_RE = /\.(mp4|webm|m4v)$/i;
// 選手紹介の動画は、終わっても得点板へ戻さず、最後の絵を出し続ける（「素材を下げる」か、次の素材のTAKEまで）。js/media_admin.js にも同じ決まりがある
const MD_HOLD_RE = /^media\/1_選手紹介\//;
let mdShown = "";        // いま出している（出そうとしている）素材と出し始めた時刻
let mdToken = 0;         // 素材を素早く切り替えたとき、古い読み込みの結果を捨てるための番号
let mdHideTimer = null;
let mdStopTimer = null;
let mdSegRaf = 0;         // 区間くり返し（js/media_loops.js）の見張り
let mdLoopKey = "";       // くり返しの設定を反映ずみの「素材|ON/OFF」（状態が変わるたびに、やり直さない）
let mdLoopWanted = false; // いま、くり返しが求められているか

// 素材が出せなかった・終わったことを、サーバーに伝えて下げる（いま出している素材の開始時刻が合うときだけ下がる）
async function mdEnded(startedAt) {
    if (IS_PREVIEW) return;
    let last = "";
    for (let i = 0; i < 3; i++) {
        try {
            const res = await fetch(`/api/control?action=mediaEnded&val=${startedAt}`);
            if (res.ok) return;
            last = `HTTP ${res.status}`;
        } catch (e) {
            last = e.message;
        }
        await new Promise(r => setTimeout(r, 500));
    }
    // 下げる合図が届かなかった：この画面だけ素材を下げて、管理画面に知らせる（管理画面では「ON AIR」のままなので、「素材を下げる」を押す）
    mdHide();
    notice(`動画が終わったことをサーバーに伝えられませんでした（${last}）。この画面では素材を下げました。管理画面の「素材を下げる」を押してください`);
}

// ---- ライブ（カメラ）：外付けカメラ・キャプチャーボードを、ブラウザで直接開く ----
// 保存してある deviceId は「管理画面のブラウザ」での番号なので、別のブラウザ（HDMI出力のEdgeなど）では番号が違うことがある。
// 番号で開けないときだけ、名前（label）が同じカメラを探して開く。見つからないときは、別のカメラに黙って切り替えず、止めて知らせる
function mdCamName(k) { return k === "cam1" ? "カメラ1" : "カメラ2"; }
function mdOpenCam(k) {
    const cam = (state.media.cameras || {})[k] || {};
    if (!cam.deviceId && !cam.label) return Promise.reject(new Error(`${mdCamName(k)}が選ばれていません。管理画面の「素材出し」→「ライブ」で選んでください`));
    const key = `${cam.deviceId}|${cam.label}`;
    if (!mdCamStreams[key]) mdCamStreams[key] = mdOpenCamNew(k, cam).catch(e => { delete mdCamStreams[key]; throw e; });
    return mdCamStreams[key];
}
async function mdOpenCamNew(k, cam) {
    const dev = navigator.mediaDevices;
    if (!dev || !dev.getUserMedia) throw new Error("このブラウザではカメラを開けません（http://localhost で開いてください）");
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    const open = id => dev.getUserMedia({ video: Object.assign({ deviceId: { exact: id } }, size), audio: false });
    if (cam.deviceId) {
        try { return await open(cam.deviceId); }
        catch (e) { if (e.name !== "OverconstrainedError" && e.name !== "NotFoundError") throw e; }   // 番号が違うだけのとき（別のブラウザで選んだ）は、名前で探す
    }
    let list = (await dev.enumerateDevices()).filter(d => d.kind === "videoinput");
    if (list.length && !list.some(d => d.label)) {
        // 名前は、カメラの使用を許可したあとでないと分からない
        const s = await dev.getUserMedia({ video: true, audio: false });
        s.getTracks().forEach(t => t.stop());
        list = (await dev.enumerateDevices()).filter(d => d.kind === "videoinput");
    }
    const norm = s => String(s).toLowerCase().replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/, "").trim();
    const want = norm(cam.label);
    const hit = want && (list.find(d => norm(d.label) === want) || list.find(d => norm(d.label) && (norm(d.label).includes(want) || want.includes(norm(d.label)))));
    if (!hit) throw new Error(`${mdCamName(k)}「${cam.label}」が見つかりません。つながっているか、ほかのソフト（OBSなど）が使っていないか確かめてください`);
    return open(hit.deviceId);
}
// 開いているカメラを閉じる（キャプチャーボードを、OBSなどほかのソフトが使えるように）
function mdReleaseCams() {
    mdCams.forEach(v => { v.classList.remove("on"); v.srcObject = null; });
    Object.keys(mdCamStreams).forEach(key => {
        const p = mdCamStreams[key];
        delete mdCamStreams[key];
        p.then(s => s.getTracks().forEach(t => t.stop())).catch(() => { /* 開けなかったカメラは、閉じるものがない（開けなかったことは、開いたときに知らせ済み） */ });
    });
}

function mdSetHole(on) {
    const want = on && MD_OBS && !IS_PREVIEW;
    const was = document.documentElement.classList.contains("md-hole");
    document.documentElement.classList.toggle("md-hole", want);
    // 穴を開けている間は、得点板などが隠れて文字の幅が測れない。閉じたら、チーム名などの縮め具合を測り直す
    if (was && !want && state) render();
}

// ---- 勢いのある切り替え（画像） ----
// 新しいスライドの全体が、正面から一気に飛び込み、着地の瞬間に、全体が揺れる（0.7秒）。前のスライドは最初に消える
// 飛び込む間は、白くフラッシュする。後ろの背景は、画像の平均の色から作る
const mdEaseIO = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const mdEaseOut = x => 1 - Math.pow(1 - x, 3);

// 画像の平均の色から、帯の色を作る（チームカラーに合わせるため）。作れなかったときは、金色にして、記録に残す
function mdThemeColor(img) {
    try {
        const c = document.createElement("canvas");
        c.width = 16; c.height = 4;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 16, 4);
        const d = g.getImageData(0, 0, 16, 4).data;
        let r = 0, gr = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; n++; }
        r /= n * 255; gr /= n * 255; b /= n * 255;
        const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b);
        const l = (mx + mn) / 2;
        let h = 0, s = 0;
        if (mx !== mn) {
            const dd = mx - mn;
            s = l > .5 ? dd / (2 - mx - mn) : dd / (mx + mn);
            h = mx === r ? (gr - b) / dd + (gr < b ? 6 : 0) : mx === gr ? (b - r) / dd + 2 : (r - gr) / dd + 4;
            h *= 60;
        }
        return `hsl(${Math.round(h)}, ${Math.round(Math.min(100, s * 100 * 1.6 + 35))}%, ${Math.round(Math.min(48, Math.max(34, l * 100 + 6)))}%)`;   // 鮮やかに（くすんだ平均の色でも、はっきり見えるように）
    } catch (e) {
        console.warn(`画像から帯の色を作れなかったため、金色にしました: ${e.message}`);
        return "#f5b700";
    }
}

// p（0〜1）の時点の絵を作る
// 前半（0〜30%・約0.2秒）：新しいスライドの全体が、正面から（手前から奥へ）一気に飛び込む。大きく迫ってきて、元の大きさにピタッと着く。
// 後半（30〜100%）：着地の衝撃で、スライド全体が激しく揺れて、だんだん落ち着く。前のスライドは最初に消えるので、ほかの人の画像は映らない
function mdDynFrame(back, p) {
    const pw = Math.min(1, p / 0.3);
    const q = 1 - Math.pow(1 - pw, 4);                          // 最初が速く、着地でピタッと止まる
    let tx = 0, ty = 0, sc = 1 + 1.4 * (1 - q);                 // 2.4倍の大きさから、元の大きさへ
    back.style.opacity = String(Math.min(1, p / 0.07));         // 出だしだけ、ほんの一瞬で現れる
    if (p > 0.3) {
        const k = (p - 0.3) / 0.7, a = (1 - k) * (1 - k);       // 着地：揺れは、だんだん小さくなる
        tx = Math.sin(k * 46) * 26 * a;
        ty = Math.cos(k * 58) * 16 * a;
        sc = 1 + 0.05 * a;                                       // 揺れで端が見えないよう、少しだけ大きくしておく
    }
    back.style.transform = `translate(${tx}px, ${ty}px) scale(${sc})`;
    // フラッシュ：着地の瞬間に、強く1回
    mdFlash.style.opacity = String(p >= 0.27 && p < 0.4 ? 0.5 * (1 - (p - 0.27) / 0.13) : 0);
}

// 動いている切り替えを、その場で最後まで終わらせる（次の素材が来たとき・終わったとき）
function mdFinishDyn() {
    if (!mdDyn) return;
    cancelAnimationFrame(mdDyn.raf);
    const back = mdDyn.back;
    mdDyn = null;
    mdImgs.forEach(i => {
        i.style.zIndex = ""; i.style.transform = ""; i.style.opacity = "";
        i.classList.toggle("on", i === back);
    });
    mdVideo.classList.remove("on");     // 下に動画があれば、止める
    mdStopVideoLater();
    mdFx.classList.remove("run");
    mdFlash.style.opacity = "0";
    md.style.background = "";
    md.classList.remove("dyn");
}

function mdDynamicSwap(back) {
    mdFinishDyn();
    // 前のスライド（動画）は、すぐに消す。飛び込むスライドの後ろには、画像から取った色の背景が見える
    const theme = mdThemeColor(back);
    md.style.background = `linear-gradient(90deg, ${theme}, #000)`;
    md.classList.add("dyn");
    mdImgs.forEach(i => i.classList.toggle("on", i === back));
    mdVideo.classList.remove("on");
    mdFx.classList.add("run");
    const DUR = 700, t0 = performance.now();
    mdDynFrame(back, 0);
    const step = now => {
        const p = Math.min(1, (now - t0) / DUR);
        mdDynFrame(back, p);
        if (p < 1) mdDyn.raf = requestAnimationFrame(step); else mdFinishDyn();
    };
    mdDyn = { raf: requestAnimationFrame(step), back };
}

function mdFadeIn() {
    md.classList.remove("hidden");
    void md.offsetWidth;   // 表示の準備を確定させてから出す（ふわっと出す動きのため）
    md.classList.add("show");
}

// 動画のくり返しを設定する。js/media_loops.js に区間のある動画（ロゴ動画）は、導入を最初の1回だけ見せ、区間（from〜to）をくり返す。
// 区間の終わりに来たら、区間の頭へ飛ぶ（炎が10.8秒ごとに同じ絵に戻るので、絵はつながる。飛ぶ間、1コマ分止まることがある）。
// 区間の無い動画は、ふつうに、最初から最後までをくり返す
let mdLoopsNotified = false;
// js/media_loops.js を読み込めなかったとき：理由を知らせて、ふつうの全体くり返しにする（黙って仮の動きにしない）
function mdLoopSegment(ref) {
    if (typeof mediaLoopSegment !== "function") {
        if (!mdLoopsNotified) {
            mdLoopsNotified = true;
            console.error("js/media_loops.js を読み込めていません");
            notice("ロゴ動画のくり返し区間の設定（media_loops.js）を読み込めなかったため、動画を最初から最後までくり返します");
        }
        return null;
    }
    return mediaLoopSegment(ref);
}

function mdSetLoop(ref, on) {
    if (!mdVideo.getAttribute("src")) return;   // 動画が下がっている・まだ読み込んでいないときは、何もしない（空の動画に、見張りを回し続けない）
    const key = `${ref}|${on}`;
    if (key === mdLoopKey) return;
    mdLoopKey = key;
    mdLoopWanted = on;
    cancelAnimationFrame(mdSegRaf);
    mdSegRaf = 0;
    const seg = on ? mdLoopSegment(ref) : null;
    const wasEnded = mdVideo.ended;   // 先に取る：loopの印を付けると、ブラウザは「終わった」の判定を外すため
    mdVideo.loop = on && !seg;   // 区間があるときは、ファイル全体のくり返しはしない
    if (on && wasEnded) {   // 選手紹介が終わって最後の絵を出している最中に、くり返しをONにした：頭から流し直す（loopの印だけでは、終わった動画は動き出さないため）
        mdVideo.currentTime = seg ? seg.from : 0;
        mdVideo.play().catch(e => console.error("くり返しの再生を始められませんでした", e));
    }
    if (!seg) return;
    const step = () => {
        mdSegRaf = requestAnimationFrame(step);
        if (!mdVideo.seeking && mdVideo.readyState >= 2 && mdVideo.currentTime >= seg.to - 0.02) mdVideo.currentTime = seg.from;
    };
    mdSegRaf = requestAnimationFrame(step);
}

function mdStopVideoLater() {
    clearTimeout(mdStopTimer);
    mdStopTimer = setTimeout(() => {
        cancelAnimationFrame(mdSegRaf); mdSegRaf = 0; mdLoopKey = ""; mdLoopWanted = false;
        mdVideo.onplaying = null; mdVideo.onended = null; mdVideo.onerror = null;
        mdVideo.pause();
        mdVideo.removeAttribute("src");
        mdVideo.load();
    }, 340);
}

function mdHide() {
    md.classList.remove("show");
    clearTimeout(mdHideTimer);
    mdHideTimer = setTimeout(() => {
        md.classList.add("hidden");
        md.classList.remove("live", "preview-live");
        mdSetHole(false);
        mdImgs.forEach(i => { i.classList.remove("on"); i.removeAttribute("src"); });
        mdVideo.classList.remove("on");
        mdReleaseCams();
    }, 320);
    mdStopVideoLater();
}

function renderMedia(m) {
    const key = m.program ? `${m.program}@${m.startedAt}` : "";
    if (key === mdShown) {
        mdSetLoop(m.program, m.loop);   // くり返しの切り替えだけは、出している最中でも反映する
        return;
    }
    mdShown = key;
    cancelAnimationFrame(mdSegRaf); mdSegRaf = 0; mdLoopKey = "";   // 前の素材のくり返しの見張りは、やめる
    const token = ++mdToken;
    mdFinishDyn();
    clearTimeout(mdHideTimer);
    clearTimeout(mdStopTimer);
    if (!m.program) { mdHide(); return; }
    const ref = m.program;
    // 出せなかったとき：この画面だけ素材を下げて、管理画面に知らせる（ほかの画面で正しく出ている素材は下げない）。
    // 管理画面では素材が「ON AIR」のままなので、「素材を下げる」を押すか、別の素材を選ぶ。同じ素材は、状態が変わるたびに読み直さない
    const fail = msg => {
        if (token !== mdToken) return;
        mdToken++;
        clearTimeout(mdLoadTimer);
        mdHide();
        notice(`${msg}（${ref}）。この画面では、素材を下げて元の画面に戻しました`);
    };
    clearTimeout(mdLoadTimer);
    mdLoadTimer = setTimeout(() => fail("素材の読み込みに時間がかかりすぎています（15秒）"), 15000);

    if (!MD_LIVES.includes(ref)) mdReleaseCams();   // ライブのあと、ほかの素材に替わったら、カメラを閉じる

    if (MD_LIVES.includes(ref)) {
        // ライブ。OBSの画面（?obs=1）では、カメラは開かず、透明な穴にして、後ろのOBSの映像キャプチャを見せる。
        // それ以外（HDMI出力・表示画面を開く）では、カメラをブラウザで直接開いて出す。管理画面のプレビューは、カメラを開かない（キャプチャーボードを同時に開けないため）
        const keys = ref === "live:cam1" ? ["cam1"] : ref === "live:cam2" ? ["cam2"] : ref === "live:cam12" ? ["cam1", "cam2"] : [];
        const dual = keys.length === 2;
        const viaObs = ref === MD_LIVE || MD_OBS;
        const bar = dual ? 0 : Math.max(0, (BOARD_W - BOARD_H * 16 / 9) / 2);
        document.getElementById("md-bar-l").style.width = `${bar}px`;
        document.getElementById("md-bar-r").style.width = `${bar}px`;
        md.classList.add("live");
        md.classList.toggle("preview-live", IS_PREVIEW);
        const cams = state.media.cameras || {};
        document.getElementById("md-live-label").textContent = ref === MD_LIVE || MD_OBS
            ? `LIVE（OBSの映像）${keys.length ? "：" + keys.map(mdCamName).join("・") : ""}`
            : `LIVE：${keys.map(k => `${mdCamName(k)}「${(cams[k] || {}).label || "未選択"}」`).join(" ／ ")}`;
        mdSetHole(viaObs);
        mdImgs.forEach(i => i.classList.remove("on"));
        mdVideo.classList.remove("on");
        mdStopVideoLater();
        clearTimeout(mdLoadTimer);
        mdCams.forEach(v => v.classList.remove("on"));
        mdFadeIn();
        if (!viaObs && !IS_PREVIEW && keys.length) {
            const camW = dual ? BOARD_W / 2 : BOARD_H * 16 / 9;
            keys.forEach((k, i) => {
                const v = mdCams[i];
                v.style.width = `${camW}px`;
                v.style.left = `${dual ? i * camW : (BOARD_W - camW) / 2}px`;
                mdOpenCam(k).then(stream => {
                    if (token !== mdToken) return;
                    v.srcObject = stream;
                    return v.play().then(() => { if (token === mdToken) v.classList.add("on"); });
                }).catch(e => fail(`カメラを開けませんでした：${e.message}`));
            });
        }
        return;
    }

    if (MD_VIDEO_RE.test(ref) && IS_PREVIEW) {
        // 管理画面のプレビューでは、動画は再生しない（最初のコマを出すだけ）。管理画面の中の小さな表示画面は3つあり、
        // そのすべてで動画を再生すると、PCが重くなって固まるため。実際の再生は、ビジョン（OBS・HDMI）の表示画面だけが行う
        clearTimeout(mdLoadTimer);
        mdVideo.onplaying = null; mdVideo.onended = null; mdVideo.onerror = null;
        mdVideo.preload = "metadata";
        mdVideo.src = mdUrl(ref);
        mdVideo.onloadeddata = () => {
            if (token !== mdToken) return;
            md.classList.remove("live", "preview-live");
            mdImgs.forEach(i => i.classList.remove("on"));
            mdVideo.classList.add("on");
            mdFadeIn();
        };
        return;
    }

    if (MD_VIDEO_RE.test(ref)) {
        mdVideo.preload = "auto";
        mdVideo.onloadeddata = null;
        mdVideo.onplaying = null; mdVideo.onended = null; mdVideo.onerror = null;
        mdVideo.src = mdUrl(ref);
        mdVideo.muted = IS_PREVIEW;
        mdSetLoop(ref, m.loop);
        const late = (Date.now() - m.startedAt) / 1000;   // 出し始めてからの秒数（開き直した画面で、途中から合わせる）
        mdVideo.onloadedmetadata = () => {
            if (token !== mdToken) return;
            const dur = mdVideo.duration;
            if (late > 1.5 && Number.isFinite(dur)) {
                if (m.loop) mdVideo.currentTime = mdLoopSegment(ref) ? mediaLoopPosition(ref, late, dur) : late % dur;   // くり返し：何周目でも、ほかの画面と位置をそろえる（区間のある動画は、区間の中で）
                else if (late < dur - 0.3) mdVideo.currentTime = late;
                else if (MD_HOLD_RE.test(ref)) mdVideo.currentTime = Math.max(0, dur - 0.05);   // 最後の絵を残す動画は、とっくに終わっていたら、最後のコマから始める（頭から流し直さない）
            }
        };
        mdVideo.onplaying = () => {
            if (token !== mdToken) return;
            clearTimeout(mdLoadTimer);
            md.classList.remove("live", "preview-live");
            mdSetHole(false);
            mdImgs.forEach(i => i.classList.remove("on"));
            mdVideo.classList.add("on");
            mdFadeIn();
        };
        mdVideo.onended = () => {
            if (token !== mdToken) return;
            if (mdLoopWanted) {
                // くり返しがONなのに、最後まで来た（区間の見張りが間に合わなかったとき）：素材を終わらせず、頭へ戻して続ける
                const seg = mdLoopSegment(ref);
                mdVideo.currentTime = seg ? seg.from : 0;
                mdVideo.play().catch(e => fail(`素材の動画をくり返せませんでした：${e.message}`));
                return;
            }
            if (MD_HOLD_RE.test(ref)) return;   // 選手紹介：終わらせない。止まった最後の絵が、そのまま出続ける
            mdEnded(m.startedAt);
        };
        mdVideo.onerror = () => fail("素材の動画を読み込めませんでした");
        mdVideo.play().catch(e => {
            if (token !== mdToken) return;
            if (mdVideo.muted) { fail(`素材の動画を再生できませんでした：${e.message}`); return; }
            // 音付きの自動再生がブラウザに止められた場合は、音なしで流す（動画に音が入っているときだけ知らせる）
            mdVideo.muted = true;
            mdVideo.play().then(() => setTimeout(() => {
                if (token !== mdToken || IS_PREVIEW || mdVideo.webkitAudioDecodedByteCount === 0) return;
                notice(`音付きで再生できなかったため、音なしで流しました（${ref}）`);
            }, 1000)).catch(e2 => fail(`素材の動画を再生できませんでした：${e2.message}`));
        });
        return;
    }

    // 画像：読み込み終えてから、裏側の画像と入れ替える（ふわっと切り替える）
    const img = new Image();
    img.onload = () => {
        if (token !== mdToken) return;
        clearTimeout(mdLoadTimer);
        const back = mdImgs.find(i => !i.classList.contains("on")) || mdImgs[0];
        const front = mdImgs.find(i => i !== back);
        back.src = mdUrl(ref);
        md.classList.remove("live", "preview-live");
        mdSetHole(false);
        if (m.dynamic) {
            // 勢いのある切り替え：下の素材（前の画像・動画）は、走り込みが終わるまで残す。出ていないときは、すぐに出して走り込ませる
            md.classList.add("dyn");
            md.classList.remove("hidden");
            md.classList.add("show");
            mdDynamicSwap(back);
            return;
        }
        back.classList.add("on");
        front.classList.remove("on");
        mdVideo.classList.remove("on");
        mdStopVideoLater();
        mdFadeIn();
    };
    img.onerror = () => fail("素材の画像を読み込めませんでした");
    img.src = mdUrl(ref);
}

// --------------------------------------------------------------------------
// 演出動画（TD・FG）：全画面で流し、終わったら得点板に戻る
// --------------------------------------------------------------------------
const fx = document.getElementById("fx");
const fxVideo = document.getElementById("fx-video");
let fxHideTimer = null;

// うまく流せなかったことを管理画面に知らせる（ビジョンには何も出さない）
// ※管理画面のプレビューは本番の出力ではないため、知らせない（管理画面を裏に回したときの誤った注意を防ぐ）
function notice(message) {
    console.error(message);
    if (IS_PREVIEW) return;
    fetch("/api/notice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message })
    }).catch(() => {});
}

// 横長モードでは videos/wide/ の同じ名前の動画（横長版）を先に使う。
// 無いとき・確認できないときは16:9の動画をそのまま流し、管理画面に知らせる（黙って切り替えない）
// ※1バイトだけ（Range）読んで、ファイルがあるかを確かめる
async function pickVideoSrc(effect) {
    if (!LAYOUT.wide) return effect.video;
    const wide = effect.video.replace(/^videos\//, "videos/wide/");
    // サーバーが返事をしないままにならないよう、3秒で打ち切る
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
        const r = await fetch(wide, { headers: { Range: "bytes=0-0" }, signal: ctrl.signal });
        if (r.ok) return wide;
        notice(r.status === 404
            ? `横長の動画がないため、16:9の動画をそのまま流しました（${effect.label}）`
            : `横長の動画を確認できなかったため、16:9の動画を流しました（${effect.label}：HTTP ${r.status}）`);
    } catch (e) {
        notice(`横長の動画を確認できなかったため、16:9の動画を流しました（${effect.label}：${e.name === "AbortError" ? "3秒以内に確認できませんでした" : e.message}）`);
    } finally {
        clearTimeout(timer);
    }
    return effect.video;
}

let fxToken = 0;   // 動画を選んでいる間に「止める」が押されたときに、古い再生を取り消すための番号
async function playEffect(effect) {
    const token = ++fxToken;
    const videoSrc = await pickVideoSrc(effect);
    if (token !== fxToken) return;
    clearTimeout(fxHideTimer);
    fxVideo.src = videoSrc;
    fxVideo.muted = IS_PREVIEW;
    fxVideo.currentTime = 0;
    fx.classList.remove("hidden");
    // 表示の準備を確定させてから出す（ふわっと出す動きのため）。描画のタイミングを待たないので、どんな状態でも確実に出る
    void fx.offsetWidth;
    fx.classList.add("show");
    fxVideo.play().catch(e => {
        if (fxVideo.muted) {
            notice(`演出動画を再生できませんでした（${effect.label}：${e.message}）`);
            endEffect();
            return;
        }
        // 音付きの自動再生がブラウザに止められた場合は、音なしで流す。
        // 動画に音が入っていたとき（＝本当に音が消えたとき）だけ管理画面に知らせる
        fxVideo.muted = true;
        fxVideo.play()
            .then(() => setTimeout(() => {
                const decoded = fxVideo.webkitAudioDecodedByteCount;
                if (IS_PREVIEW || decoded === 0) return; // 音の入っていない動画なので、音なしでも同じ
                notice(decoded === undefined
                    ? `音付きで再生できなかったため、音なしで流しました（${effect.label}）`
                    : `この動画には音が入っていますが、音付きで再生できなかったため音なしで流しました（${effect.label}）`);
            }, 1000))
            .catch(e2 => { notice(`演出動画を再生できませんでした（${effect.label}：${e2.message}）`); endEffect(); });
    });
}

function endEffect() {
    fx.classList.remove("show");
    clearTimeout(fxHideTimer);
    fxHideTimer = setTimeout(() => {
        fxVideo.pause();
        fxVideo.removeAttribute("src");
        fxVideo.load();
        fx.classList.add("hidden");
    }, 260);
}

fxVideo.addEventListener("ended", endEffect);
fxVideo.addEventListener("error", () => {
    if (!fxVideo.getAttribute("src")) return;
    notice(`演出動画を読み込めませんでした（${fxVideo.getAttribute("src")}）`);
    endEffect();
});

// --------------------------------------------------------------------------
// 表示中は画面をスリープさせない（試合中にビジョンが真っ暗になるのを防ぐ）
// ※画面が隠れると解除されるため、再び見えたときに取り直す
// --------------------------------------------------------------------------
async function keepScreenOn() {
    if (!("wakeLock" in navigator)) {
        console.warn("このブラウザは画面のスリープ防止に対応していません。PCの電源設定で画面をオフにしない設定にしてください。");
        return;
    }
    try {
        await navigator.wakeLock.request("screen");
    } catch (e) {
        console.warn(`画面のスリープ防止を設定できませんでした: ${e.message}`);
    }
}
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") keepScreenOn();
});

window.addEventListener("resize", fitToWindow);
fitToWindow();
connect();
keepScreenOn();
// フォント読み込み後は文字の幅が変わるので、チーム名の縮め具合を計算し直す
document.fonts.ready.then(render);

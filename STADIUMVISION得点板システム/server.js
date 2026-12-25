/* ==========================================================================
   スタジアムビジョン得点板 - SSE同期 ＆ API制御用ローカルサーバー (Node.js)
   - 管理画面(dashboard.html)の操作を、表示画面(scoreboard.html)へ即時に送る
   - 状態は data/state.json に保存し、PCやブラウザが落ちても続きから再開できる
   - Stream Deck 等から /api/control で操作できる
   ========================================================================== */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3006;   // 試験用に別のポートで動かすときだけ PORT を指定する。指定が無ければ3006
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LOGO_DIR = path.join(__dirname, 'logos');
const LOGO_EXTS = ['.png', '.jpg', '.jpeg', '.svg', '.webp'];
const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const VIDEO_DIR = path.join(__dirname, 'videos');
const VIDEO_EXTS = ['.mp4', '.webm', '.m4v'];
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
// 反則の画像（1920×1080）。このフォルダに入れた画像が、管理画面の反則ボタンになる
const PENALTY_DIR = path.join(__dirname, 'penalties');
const PENALTY_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
// 反則画像のファイル名「01_5yd_フォルススタート.png」＝ 番号_罰退ヤード_反則名
const PENALTY_NAME_RE = /^(\d+)_(\d+)yd_(.+)$/;
// 音楽（管理画面のPCで鳴らす）。このフォルダに入れた曲が、管理画面の音楽バーのボタンになる
const MUSIC_DIR = path.join(__dirname, 'music');
const MUSIC_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'];
// 曲のファイル名の頭の「01_」は並び順の番号（ボタンには番号を除いた曲名を出す）
const MUSIC_NAME_RE = /^(\d+)_(.+)$/;

// 素材出し（選手紹介スライド・次戦告知・VTR・ロゴ動画など）。media/ フォルダの中身が、管理画面の「素材出し」の一覧になる
//   media/<種類>/<グループ>/<ファイル>   例: media/1_選手紹介/早稲田/7.QB_99_山田太郎.jpg
//   media/<種類>/<ファイル> でもよい（グループなし）。種類・グループ・ファイルの頭の「1_」「7.」は並び順の番号
const MEDIA_DIR = path.join(__dirname, 'media');
const MEDIA_IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
const MEDIA_VIDEO_EXTS = ['.mp4', '.webm', '.m4v'];
// 管理画面で「ファイル／フォルダを読み込む」で選んだ素材の入れ先：media/4_読み込み/<グループ>/ 。読み込みでは、すでにある素材を上書きしない
const MEDIA_IMPORT_CAT = '4_読み込み';
try { fs.mkdirSync(path.join(MEDIA_DIR, MEDIA_IMPORT_CAT), { recursive: true }); } catch (e) { console.error(`[素材] 「その他」のフォルダを作れませんでした（${e.code || e.message}）`); }
const MAX_MEDIA_IMPORT_BYTES = 2 * 1024 * 1024 * 1024;
const MEDIA_LIVE = 'live:obs';
// ライブ：カメラ1・カメラ2（外付けカメラ・キャプチャーボードを、ブラウザで直接開く）、カメラ1・2を左右に並べる、OBSの映像（OBSの映像キャプチャデバイスを、透明な穴から見せる）
const MEDIA_LIVES = [MEDIA_LIVE, 'live:cam1', 'live:cam2', 'live:cam12'];
// ファイルではない特別な項目：対戦バナーを出す／得点板に戻す（バナー・素材・反則・演出を全部下げる）
const MEDIA_CONTROLS = ['banner:show', 'board:clear'];   // ライブ映像（OBSの映像を、中央の16:9の穴から見せる）。ファイルではない特別な項目
const MEDIA_ORDER_RE = /^(\d+)[._ ](.+)$/;                 // 「7.QB_99_山田太郎」「1_選手紹介」の、番号と名前
const MEDIA_PLAYER_RE = /^([A-Za-z]+)_(\d+)_(.+)$/;         // 「QB_99_山田太郎」＝ ポジション_背番号_氏名

// ロゴの縁取り（色と太さ）の初期値：白・5
const OUTLINE_MAX = 12;
function defaultOutline() {
    return { color: "#ffffff", width: 5 };
}

// 対戦バナーの初期値（対戦は未登録）
const BANNER_MAX_MATCHES = 8;
function defaultBanner() {
    return {
        date: "",          // 試合日（YYYY-MM-DD）。曜日は表示画面で日付から計算する
        venue: "",         // 会場
        leagueLogo: "",    // リーグロゴ（logos/ フォルダの画像。空なら出さない）
        interval: 30,      // 対戦を切り替える秒数
        footer: true,      // 日付・会場・キックオフの帯を出すか（ハーフタイムなどは出さない）
        active: false,     // バナーを出しているか
        startedAt: 0,      // バナーを出し始めた時刻（ミリ秒）。①②…の切り替えをすべての表示画面でそろえる
        matches: []        // 対戦の一覧
    };
}

// 素材出しの初期値
function defaultMedia() {
    return {
        preview: "",       // PREVIEWに入れている素材（空＝なし）。管理画面を開いたすべての端末で同じものが見える
        program: "",       // いまビジョンに出している素材（空＝出していない）
        startedAt: 0,      // 出し始めた時刻（ミリ秒）。動画の再生位置を、すべての表示画面でそろえる
        loop: false,       // 動画をくり返すか
        autoNext: true,    // TAKEしたら、次の素材を自動でPREVIEWに入れるか
        dynamic: true,     // 画像の切り替えを、勢いのある演出（斜めのワイプ・光・ズーム）にするか。オフならふわっと切り替える
        cameras: { cam1: { deviceId: "", label: "" }, cam2: { deviceId: "", label: "" } }   // ライブで使うカメラ（deviceId は選んだブラウザでの番号、label は名前。別のブラウザでは名前で探す）
    };
}

// 初めて起動したときの状態（保存ファイルがまだ無いときだけ使う）
function initialState() {
    return {
        tournament: "",
        home: { name: "", color: "#3f3f46", logo: "", outline: defaultOutline(), tdVideo: "", q: [0, 0, 0, 0, 0], to: 3 },
        away: { name: "", color: "#3f3f46", logo: "", outline: defaultOutline(), tdVideo: "", q: [0, 0, 0, 0, 0], to: 3 },
        period: 1,            // 1〜4 = 1Q〜4Q, 5 = OT
        possession: "none",   // home / away / none
        down: 1,              // 1〜4
        togo: "10",           // 数字(1〜99) / GOAL / INCHES
        ballOn: 25,           // 1〜50
        showDown: true,
        showBall: true,
        fgVideo: "",          // FG(+3)の演出動画（チーム共通）
        effectsOn: true,      // TD(+6)・FG(+3)を押したときに演出動画を流すか
        banner: defaultBanner(),
        penalty: "",          // いまビジョンに出している反則の画像（penalties/ フォルダの画像。空なら出さない）
        media: defaultMedia()
    };
}

// ==========================================================================
// 状態のチェック（おかしな値は受け付けずにエラーを返す）
// ==========================================================================
const TEAM_KEYS = ['name', 'color', 'logo', 'outline', 'tdVideo', 'q', 'to'];
const STATE_KEYS = ['tournament', 'home', 'away', 'period', 'possession', 'down', 'togo', 'ballOn', 'showDown', 'showBall', 'fgVideo', 'effectsOn', 'banner', 'penalty', 'media'];

// ロゴの指定（空＝ロゴなし、または logos/ フォルダ内の画像）をチェックする
function validateLogo(v, label) {
    if (typeof v !== 'string') return `${label}: ロゴの指定が正しくありません`;
    if (v === '') return null;
    const m = /^logos\/([^\/\\]+)$/.exec(v);
    if (!m || !LOGO_EXTS.includes(path.extname(m[1]).toLowerCase())) return `${label}: ロゴの指定が正しくありません (${v})`;
    if (!fs.existsSync(path.join(LOGO_DIR, m[1]))) return `${label}: ロゴファイルが見つかりません (${v})`;
    return null;
}

function validateOutline(o, label) {
    if (!o || typeof o !== 'object' || Array.isArray(o) || !sameKeys(o, ['color', 'width'])) return `${label}: ロゴの縁取りの設定が正しくありません`;
    if (typeof o.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(o.color)) return `${label}: ロゴの縁取りの色が正しくありません (${o.color})`;
    if (!isInt(o.width, 0, OUTLINE_MAX)) return `${label}: ロゴの縁取りの太さは0〜${OUTLINE_MAX}にしてください`;
    return null;
}

// 実在する日付か（YYYY-MM-DD）
function isValidDate(v) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const BANNER_KEYS = ['date', 'venue', 'leagueLogo', 'interval', 'footer', 'active', 'startedAt', 'matches'];
const MATCH_KEYS = ['id', 'show', 'kickoff', 'home', 'away'];
const BANNER_TEAM_KEYS = ['name', 'nick', 'color', 'logo', 'outline', 'logoScale'];

function validateBanner(b) {
    if (!b || typeof b !== 'object' || Array.isArray(b) || !sameKeys(b, BANNER_KEYS)) return '対戦バナーの設定の項目が正しくありません';
    if (typeof b.date !== 'string' || (b.date !== '' && !isValidDate(b.date))) return `対戦バナー: 日付が正しくありません (${b.date})`;
    if (typeof b.venue !== 'string' || b.venue.length > 40) return '対戦バナー: 会場は40文字以内にしてください';
    const llErr = validateLogo(b.leagueLogo, '対戦バナーのリーグロゴ');
    if (llErr) return llErr;
    if (!isInt(b.interval, 5, 600)) return '対戦バナー: 切り替えの秒数は5〜600にしてください';
    if (typeof b.footer !== 'boolean' || typeof b.active !== 'boolean') return '対戦バナー: 表示の設定が正しくありません';
    if (!isInt(b.startedAt, 0, Number.MAX_SAFE_INTEGER)) return '対戦バナー: 開始時刻が正しくありません';
    if (!Array.isArray(b.matches) || b.matches.length > BANNER_MAX_MATCHES) return `対戦バナー: 対戦は${BANNER_MAX_MATCHES}件までにしてください`;
    const ids = new Set();
    for (let i = 0; i < b.matches.length; i++) {
        const m = b.matches[i];
        const label = `対戦${i + 1}`;
        if (!m || typeof m !== 'object' || Array.isArray(m) || !sameKeys(m, MATCH_KEYS)) return `${label}: 項目が正しくありません`;
        if (typeof m.id !== 'string' || !/^[a-z0-9_]{1,40}$/.test(m.id) || ids.has(m.id)) return `${label}: 番号(id)が正しくありません`;
        ids.add(m.id);
        if (typeof m.show !== 'boolean') return `${label}: 「表示する」の値が正しくありません`;
        if (typeof m.kickoff !== 'string' || (m.kickoff !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(m.kickoff))) return `${label}: キックオフ時間は 12:00 のように入力してください (${m.kickoff})`;
        for (const side of ['home', 'away']) {
            const t = m[side];
            const tl = `${label}の${side === 'home' ? '左' : '右'}チーム`;
            if (!t || typeof t !== 'object' || Array.isArray(t) || !sameKeys(t, BANNER_TEAM_KEYS)) return `${tl}: 項目が正しくありません`;
            if (typeof t.name !== 'string' || t.name.length > 30) return `${tl}: 大学名は30文字以内にしてください`;
            if (typeof t.nick !== 'string' || t.nick.length > 30) return `${tl}: ニックネームは30文字以内にしてください`;
            if (typeof t.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(t.color)) return `${tl}: チームカラーが正しくありません (${t.color})`;
            const e = validateLogo(t.logo, tl) || validateOutline(t.outline, tl);
            if (e) return e;
            if (!isInt(t.logoScale, 50, 200)) return `${tl}: ロゴの大きさは50〜200%にしてください`;
        }
    }
    if (b.active && !b.matches.some(m => m.show)) return '「表示する」にチェックの入った対戦が1件もないため、バナーを出せません（出している最中は、すべてのチェックを外すことはできません）';
    return null;
}

// 演出動画の指定（空＝未登録、または videos/ フォルダ内の動画）をチェックする
function validateVideo(v, label) {
    if (typeof v !== 'string') return `${label}の指定が正しくありません`;
    if (v === '') return null;
    const m = /^videos\/([^\/\\]+)$/.exec(v);
    if (!m || !VIDEO_EXTS.includes(path.extname(m[1]).toLowerCase())) return `${label}の指定が正しくありません (${v})`;
    if (!fs.existsSync(path.join(VIDEO_DIR, m[1]))) return `${label}のファイルが見つかりません (${v})`;
    return null;
}

// 反則画像の指定（空＝出さない、または penalties/ フォルダ内の画像）をチェックする
function validatePenalty(v) {
    if (typeof v !== 'string') return '反則の画像の指定が正しくありません';
    if (v === '') return null;
    const m = /^penalties\/([^\/\\]+)$/.exec(v);
    if (!m || !PENALTY_EXTS.includes(path.extname(m[1]).toLowerCase())) return `反則の画像の指定が正しくありません (${v})`;
    if (!fs.existsSync(path.join(PENALTY_DIR, m[1]))) return `反則の画像が見つかりません (${v})`;
    return null;
}

// 反則画像の一覧（ファイル名の番号順）。名前の決まりに合わない画像も、ファイル名をそのまま名前にして並べる
function listPenalties() {
    return fs.readdirSync(PENALTY_DIR)
        .filter(f => PENALTY_EXTS.includes(path.extname(f).toLowerCase()))
        .map(f => {
            const stem = path.basename(f, path.extname(f));
            const m = PENALTY_NAME_RE.exec(stem);
            return m
                ? { path: `penalties/${f}`, no: Number(m[1]), yards: Number(m[2]), name: m[3] }
                : { path: `penalties/${f}`, no: null, yards: null, name: stem };
        })
        .sort((a, b) => (a.no === null) - (b.no === null) || (a.no - b.no) || a.name.localeCompare(b.name, 'ja'));
}

// 曲の一覧（番号付きは番号順、番号なしはその後に名前順）
function listMusic() {
    return fs.readdirSync(MUSIC_DIR)
        .filter(f => MUSIC_EXTS.includes(path.extname(f).toLowerCase()))
        .map(f => {
            const stem = path.basename(f, path.extname(f));
            const m = MUSIC_NAME_RE.exec(stem);
            return m
                ? { path: `music/${f}`, no: Number(m[1]), name: m[2] }
                : { path: `music/${f}`, no: null, name: stem };
        })
        .sort((a, b) => (a.no === null) - (b.no === null) || (a.no - b.no) || a.name.localeCompare(b.name, 'ja'));
}

// 素材の指定（空・ライブ・media/ の中のファイル）の形をチェックする。ファイルがあるかは、操作のときに確かめる
function validateMediaRef(v, label) {
    if (typeof v !== 'string') return `素材出し: ${label}の指定が正しくありません`;
    if (v === '' || MEDIA_LIVES.includes(v) || MEDIA_CONTROLS.includes(v)) return null;
    // 反則の画像（penalties/）・演出動画（videos/）も、素材出しの一覧に並べて、同じ PREVIEW→TAKE で出す。形だけを確かめる（ファイルがあるかは、操作のときに確かめる）
    if (/^penalties\/[^\/\\:]+$/.test(v) && !v.includes('..')) return PENALTY_EXTS.includes(path.extname(v).toLowerCase()) ? null : `素材出し: ${label}の形式に対応していません (${v})`;
    if (/^videos\/[^\/\\:]+$/.test(v) && !v.includes('..')) return VIDEO_EXTS.includes(path.extname(v).toLowerCase()) ? null : `素材出し: ${label}の形式に対応していません (${v})`;
    const segs = v.split('/');
    if (segs[0] !== 'media' || segs.length < 3 || segs.length > 4 || segs.some(s => s === '' || s === '.' || s === '..' || /[\\:]/.test(s))) return `素材出し: ${label}の指定が正しくありません (${v})`;
    const ext = path.extname(v).toLowerCase();
    if (!MEDIA_IMAGE_EXTS.includes(ext) && !MEDIA_VIDEO_EXTS.includes(ext)) return `素材出し: ${label}の形式に対応していません (${v})`;
    return null;
}

function validateMedia(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || !sameKeys(m, ['preview', 'program', 'startedAt', 'loop', 'autoNext', 'dynamic', 'cameras'])) return '素材出しの設定の項目が正しくありません';
    const e = validateMediaRef(m.preview, 'PREVIEW') || validateMediaRef(m.program, 'いま出している素材');
    if (e) return e;
    if (!isInt(m.startedAt, 0, Number.MAX_SAFE_INTEGER)) return '素材出し: 開始時刻が正しくありません';
    if (typeof m.loop !== 'boolean' || typeof m.autoNext !== 'boolean' || typeof m.dynamic !== 'boolean') return '素材出し: 設定の値が正しくありません';
    if (!m.cameras || typeof m.cameras !== 'object' || Array.isArray(m.cameras) || !sameKeys(m.cameras, ['cam1', 'cam2'])) return '素材出し: カメラの設定の項目が正しくありません';
    for (const k of ['cam1', 'cam2']) {
        const c = m.cameras[k];
        if (!c || typeof c !== 'object' || Array.isArray(c) || !sameKeys(c, ['deviceId', 'label'])) return `素材出し: ${k === 'cam1' ? 'カメラ1' : 'カメラ2'}の設定が正しくありません`;
        if (typeof c.deviceId !== 'string' || c.deviceId.length > 300 || typeof c.label !== 'string' || c.label.length > 300) return `素材出し: ${k === 'cam1' ? 'カメラ1' : 'カメラ2'}の設定が長すぎます`;
    }
    return null;
}

// ファイルの並び順の番号と名前に分ける（「7.QB_99_山田太郎」→ no=7）。番号が無ければ no=null
function splitOrder(stem) {
    const m = MEDIA_ORDER_RE.exec(stem);
    return m ? { no: Number(m[1]), rest: m[2] } : { no: null, rest: stem };
}

// 素材の一覧。呼ばれるたびにフォルダを読み直す（素材を足してもサーバーの再起動は要らない）。
// フォルダを読めないときは、黙って空にせず例外にする。対応していないファイルは problems に入れて知らせる
function listMedia() {
    const problems = [];
    const byOrder = (a, b) => (a.no === null) - (b.no === null) || (a.no - b.no) || a.name.localeCompare(b.name, 'ja', { numeric: true });
    const itemOf = (rel, file) => {
        const ext = path.extname(file).toLowerCase();
        const kind = MEDIA_IMAGE_EXTS.includes(ext) ? 'image' : MEDIA_VIDEO_EXTS.includes(ext) ? 'video' : null;
        if (!kind) { problems.push(`対応していない形式のファイルがあります（${rel}）`); return null; }
        const { no, rest } = splitOrder(path.basename(file, path.extname(file)));
        const p = MEDIA_PLAYER_RE.exec(rest);
        return { path: rel, kind, no, name: rest, label: p ? `${p[1].toUpperCase()} #${p[2]} ${p[3]}` : rest, pos: p ? p[1].toUpperCase() : '', jersey: p ? Number(p[2]) : null };
    };
    const readDir = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(d => !d.name.startsWith('.') && !d.name.startsWith('~$'));
    const categories = readDir(MEDIA_DIR).filter(d => d.isDirectory()).map(cd => {
        const co = splitOrder(cd.name);
        const catDir = path.join(MEDIA_DIR, cd.name);
        const groups = [];
        const loose = [];
        readDir(catDir).forEach(e => {
            if (e.isFile()) {
                const it = itemOf(`media/${cd.name}/${e.name}`, e.name);
                if (it) loose.push(it);
            } else if (e.isDirectory()) {
                const go = splitOrder(e.name);
                const items = readDir(path.join(catDir, e.name)).filter(f => f.isFile())
                    .map(f => itemOf(`media/${cd.name}/${e.name}/${f.name}`, f.name)).filter(Boolean).sort(byOrder);
                groups.push({ name: go.rest, no: go.no, folder: e.name, items });
            }
        });
        if (loose.length) groups.unshift({ name: '', no: null, folder: '', items: loose.sort(byOrder) });
        groups.sort((a, b) => (a.name === '' ? -1 : b.name === '' ? 1 : byOrder(a, b)));
        return { name: cd.name === MEDIA_IMPORT_CAT ? 'その他' : co.rest, no: co.no, folder: cd.name, groups };
    }).sort(byOrder);
    // 反則・演出動画・バナー・得点板：素材のフォルダではなく、すでにあるものを、素材出しの一覧にも並べる
    const virt = (key, name, groups) => categories.push({ name, no: null, folder: '', key, virtual: true, groups });
    const penGroups = new Map();
    listPenalties().forEach(p => {
        const g = p.yards === null ? 'その他' : `${p.yards}ヤード`;
        if (!penGroups.has(g)) penGroups.set(g, []);
        penGroups.get(g).push({ path: p.path, kind: 'image', no: p.no, name: p.name, label: p.no === null ? p.name : `${p.name}`, pos: '', jersey: null });
    });
    virt('__pen', '反則', [...penGroups.entries()].map(([g, items]) => ({ name: g, no: null, folder: `pen-${g}`, items })));
    const fxGroups = { 'TD': [], 'FG': [], 'その他': [] };
    fs.readdirSync(VIDEO_DIR).filter(f => VIDEO_EXTS.includes(path.extname(f).toLowerCase())).sort((a, b) => a.localeCompare(b, 'ja')).forEach(f => {
        const stem = path.basename(f, path.extname(f));
        const g = /^(touchdown_|TD[ _])/i.test(stem) ? 'TD' : /^(fieldgoal|kick)/i.test(stem) ? 'FG' : 'その他';
        fxGroups[g].push({ path: `videos/${f}`, kind: 'video', no: null, name: stem, label: stem.replace(/^(touchdown_|TD[ _])/i, 'TD ').replace(/_/g, ' '), pos: '', jersey: null });
    });
    virt('__fx', '演出動画（TD・FG）', Object.entries(fxGroups).filter(([, items]) => items.length).map(([g, items]) => ({ name: g, no: null, folder: `fx-${g}`, items })));
    virt('__ctl', 'バナー・得点板', [{ name: '', no: null, folder: 'ctl', items: [
        { path: 'banner:show', kind: 'control', no: null, name: '対戦バナー', label: '対戦バナーを出す（①から）', pos: '', jersey: null },
        { path: 'board:clear', kind: 'control', no: null, name: '得点板', label: '得点板に戻す（バナー・素材・反則・演出を全部下げる）', pos: '', jersey: null }
    ] }]);
    // ライブ（ファイルではない特別な項目）は、いつも最後に付ける
    categories.push({ name: 'ライブ', no: null, folder: '', key: '__live', virtual: true, groups: [{ name: '', no: null, folder: '', items: [
        { path: 'live:cam1', kind: 'live', no: null, name: 'カメラ1', label: 'カメラ1（中央に出す）', pos: '', jersey: null },
        { path: 'live:cam2', kind: 'live', no: null, name: 'カメラ2', label: 'カメラ2（中央に出す）', pos: '', jersey: null },
        { path: 'live:cam12', kind: 'live', no: null, name: 'カメラ1・2', label: 'カメラ1・2（左右に並べて出す）', pos: '', jersey: null },
        { path: MEDIA_LIVE, kind: 'live', no: null, name: 'OBSの映像', label: 'OBSの映像（OBSの映像キャプチャを、中央の穴から見せる）', pos: '', jersey: null }
    ] }] });
    return { categories, problems };
}

// 素材のファイルが実在するか（操作のときに確かめる）
function mediaFileExists(ref) {
    if (MEDIA_LIVES.includes(ref) || MEDIA_CONTROLS.includes(ref)) return true;
    if (validateMediaRef(ref, '素材')) return false;
    if (ref.startsWith('penalties/')) return validatePenalty(ref) === null;
    if (ref.startsWith('videos/')) return validateVideo(ref, '演出動画') === null;
    const full = path.join(__dirname, ...ref.split('/'));
    return full.startsWith(MEDIA_DIR + path.sep) && fs.existsSync(full);
}

// 同じグループの中で、いまの素材の前後の素材
function mediaSibling(ref, delta) {
    const { categories } = listMedia();
    for (const c of categories) for (const g of c.groups) {
        const i = g.items.findIndex(it => it.path === ref);
        if (i >= 0) return { items: g.items, index: i, target: g.items[i + delta] || null };
    }
    return null;
}

function isInt(v, min, max) {
    return Number.isInteger(v) && v >= min && v <= max;
}

function sameKeys(obj, keys) {
    const k = Object.keys(obj).sort();
    return k.length === keys.length && [...keys].sort().every((x, i) => x === k[i]);
}

function validateTeam(t, label) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) return `${label}: チーム情報がありません`;
    if (!sameKeys(t, TEAM_KEYS)) return `${label}: 項目が正しくありません (${Object.keys(t).join(',')})`;
    if (typeof t.name !== 'string' || t.name.length > 30) return `${label}: チーム名は30文字以内の文字列にしてください`;
    if (typeof t.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(t.color)) return `${label}: チームカラーが正しくありません (${t.color})`;
    const lErr = validateLogo(t.logo, label) || validateOutline(t.outline, label);
    if (lErr) return lErr;
    const vErr = validateVideo(t.tdVideo, `${label}: TD演出動画`);
    if (vErr) return vErr;
    if (!Array.isArray(t.q) || t.q.length !== 5 || !t.q.every(v => isInt(v, 0, 199))) return `${label}: Qごとの得点が正しくありません`;
    if (!isInt(t.to, 0, 3)) return `${label}: タイムアウト残数は0〜3にしてください`;
    return null;
}

function validateState(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return '状態データがありません';
    if (!sameKeys(s, STATE_KEYS)) return `項目が正しくありません (${Object.keys(s).join(',')})`;
    if (typeof s.tournament !== 'string' || s.tournament.length > 60) return '大会名は60文字以内の文字列にしてください';
    const teamErr = validateTeam(s.home, '左チーム') || validateTeam(s.away, '右チーム');
    if (teamErr) return teamErr;
    if (!isInt(s.period, 1, 5)) return 'クォーターが正しくありません';
    if (!['home', 'away', 'none'].includes(s.possession)) return '攻撃権が正しくありません';
    if (!isInt(s.down, 1, 4)) return 'ダウンは1〜4にしてください';
    if (typeof s.togo !== 'string' || !(/^(GOAL|INCHES)$/.test(s.togo) || (/^\d{1,2}$/.test(s.togo) && Number(s.togo) >= 1))) return '残り距離は1〜99、GOAL、INCHESのいずれかにしてください';
    if (!isInt(s.ballOn, 1, 50)) return 'BALL ONは1〜50にしてください';
    if (typeof s.showDown !== 'boolean' || typeof s.showBall !== 'boolean') return '表示切替の値が正しくありません';
    const fgErr = validateVideo(s.fgVideo, 'FG演出動画');
    if (fgErr) return fgErr;
    if (typeof s.effectsOn !== 'boolean') return '演出動画のオン・オフの値が正しくありません';
    return validateBanner(s.banner) || validatePenalty(s.penalty) || validateMedia(s.media);
}

// ==========================================================================
// 状態の読み込み・保存
// ==========================================================================
function loadState() {
    if (!fs.existsSync(STATE_FILE)) {
        console.log('[起動] 保存データが無いため、初期状態で開始します');
        return initialState();
    }
    // 保存データが壊れている場合は、勝手に初期化せずに止める（試合中のデータを失わないため）
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    let s;
    try {
        s = JSON.parse(raw);
    } catch (e) {
        throw new Error(`保存データ(${STATE_FILE})を読み込めません: ${e.message}`);
    }
    // 機能を追加する前の保存データには、新しい項目を書き足す（何を足したかは記録に残す）
    ['home', 'away'].forEach(side => {
        const t = s[side];
        if (!t || typeof t !== 'object') return;
        const label = side === 'home' ? '左' : '右';
        if (!('outline' in t)) {
            t.outline = defaultOutline();
            console.log(`[起動] 以前の形式の保存データのため、${label}チームにロゴの縁取り設定（白・5）を追加しました`);
        }
        if (!('tdVideo' in t)) {
            t.tdVideo = '';
            console.log(`[起動] 以前の形式の保存データのため、${label}チームにTD演出動画の欄（未登録）を追加しました`);
        }
    });
    if (!('fgVideo' in s)) {
        s.fgVideo = '';
        console.log('[起動] 以前の形式の保存データのため、FG演出動画の欄（未登録）を追加しました');
    }
    if (!('effectsOn' in s)) {
        s.effectsOn = true;
        console.log('[起動] 以前の形式の保存データのため、演出動画の設定（オン）を追加しました');
    }
    if (!('banner' in s)) {
        s.banner = defaultBanner();
        console.log('[起動] 以前の形式の保存データのため、対戦バナーの設定（対戦は未登録）を追加しました');
    }
    if (s.banner && Array.isArray(s.banner.matches)) {
        s.banner.matches.forEach((m, i) => {
            if (m && typeof m === 'object' && !('show' in m)) {
                m.show = true;
                console.log(`[起動] 以前の形式の保存データのため、対戦${i + 1}に「表示する」（チェックあり）を追加しました`);
            }
        });
    }
    if (!('penalty' in s)) {
        s.penalty = '';
        console.log('[起動] 以前の形式の保存データのため、反則表示の欄（出さない）を追加しました');
    } else if (s.penalty !== '') {
        // 反則の表示はその場かぎりのもの。起動し直したときに、急にビジョンへ出ないよう消してから始める
        console.log(`[起動] 前回の終了時に出ていた反則表示（${s.penalty}）を消して始めます`);
        s.penalty = '';
    }
    if (!('media' in s)) {
        s.media = defaultMedia();
        console.log('[起動] 以前の形式の保存データのため、素材出しの設定（何も出していない状態）を追加しました');
    } else if (s.media && typeof s.media === 'object' && s.media.program !== '') {
        // 素材の表示はその場かぎりのもの。起動し直したときに、急にビジョンへ出ないよう消してから始める
        console.log(`[起動] 前回の終了時に出ていた素材（${s.media.program}）を消して始めます`);
        s.media.program = '';
    }
    if (s.media && typeof s.media === 'object' && !('cameras' in s.media)) {
        s.media.cameras = { cam1: { deviceId: '', label: '' }, cam2: { deviceId: '', label: '' } };
        console.log('[起動] 以前の形式の保存データのため、素材出しのカメラの設定（未選択）を追加しました');
    }
    if (s.media && typeof s.media === 'object' && !('dynamic' in s.media)) {
        s.media.dynamic = true;
        console.log('[起動] 以前の形式の保存データのため、素材出しの「勢いのある切り替え」（オン）を追加しました');
    }
    if (s.media && typeof s.media === 'object' && s.media.preview !== '' && validateMediaRef(s.media.preview, 'PREVIEW') === null && !mediaFileExists(s.media.preview)) {
        console.log(`[起動] PREVIEWに入っていた素材（${s.media.preview}）が見つからないため、PREVIEWを空にします`);
        s.media.preview = '';
    }
    const err = validateState(s);
    if (err) throw new Error(`保存データ(${STATE_FILE})の内容が正しくありません: ${err}`);
    console.log('[起動] 保存データから前回の状態を復元しました');
    return s;
}

// フォルダの中に、中身がまったく同じファイルがあれば、その名前を返す（無ければ null）
// 大きさが同じファイルだけを、少しずつ読みながら1バイトずつ比べる（大きな動画でもメモリを使いすぎない）
function findSameFile(dir, exts, filePath) {
    const size = fs.statSync(filePath).size;
    const CHUNK = 1024 * 1024;
    const sameContent = other => {
        const fa = fs.openSync(filePath, 'r');
        const fb = fs.openSync(other, 'r');
        try {
            const a = Buffer.alloc(CHUNK), b = Buffer.alloc(CHUNK);
            for (let pos = 0; pos < size; pos += CHUNK) {
                const na = fs.readSync(fa, a, 0, CHUNK, pos);
                const nb = fs.readSync(fb, b, 0, CHUNK, pos);
                if (na !== nb || !a.subarray(0, na).equals(b.subarray(0, nb))) return false;
            }
            return true;
        } finally {
            fs.closeSync(fa);
            fs.closeSync(fb);
        }
    };
    for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f);
        if (full === filePath || !exts.includes(path.extname(f).toLowerCase())) continue;
        if (fs.statSync(full).size === size && sameContent(full)) return f;
    }
    return null;
}

// 指定ミリ秒だけ待つ（保存のやり直しの間隔用）
function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function saveState(s) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // 書き込み途中で止まってもファイルが壊れないよう、一時ファイルに書いてから置き換える
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf-8');
    renameWithRetry(tmp, STATE_FILE);
}

// OneDrive などの同期ソフトがファイルを一瞬つかんでいると置き換えに失敗するため、少し待ってやり直す
function renameWithRetry(from, to) {
    const RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES'];
    for (let attempt = 1; ; attempt++) {
        try {
            fs.renameSync(from, to);
            if (attempt > 1) console.log(`[保存] ${attempt}回目で保存できました (${path.basename(to)})`);
            return;
        } catch (e) {
            if (!RETRY_CODES.includes(e.code) || attempt >= 10) throw e;
            sleepSync(50);
        }
    }
}

let state = loadState();

// ==========================================================================
// 表示画面・管理画面への一斉送信 (SSE)
// ==========================================================================
let clients = [];

function broadcastState() {
    broadcastEvent('UPDATE_STATE', state);
}

// 状態とは別の合図（演出動画の再生・停止、お知らせ）を送る。状態に残さないので、画面を開き直しても再生されない
function broadcastEvent(name, data) {
    const text = JSON.stringify(data);
    clients.forEach(client => client.write(`event: ${name}\ndata: ${text}\n\n`));
}

// 送られてきた「変えた項目だけ」を今の状態に重ねる（送られていない項目はそのまま）
function mergePatch(base, patch) {
    const out = JSON.parse(JSON.stringify(base));
    (function merge(target, src, pathLabel) {
        Object.keys(src).forEach(key => {
            if (!(key in target)) throw new Error(`不明な項目です (${pathLabel}${key})`);
            const v = src[key];
            if (v && typeof v === 'object' && !Array.isArray(v) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
                merge(target[key], v, `${pathLabel}${key}.`);
            } else {
                target[key] = v;
            }
        });
    })(out, patch, '');
    return out;
}

// 保存できたときだけ反映する（表示と保存データを常に一致させる）
function commit(next) {
    const err = validateState(next);
    if (err) return err;
    try {
        saveState(next);
    } catch (e) {
        console.error(`[保存失敗] ${e.code || ''} ${e.message}`);
        return `保存できなかったため反映していません（${e.code || e.message}）。もう一度操作してください`;
    }
    state = next;
    broadcastState();
    return null;
}

function sendJson(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(obj));
}

// 受け取ったデータは最後にまとめて文字に直す（日本語の文字が途中で分かれて化けないように）
function readBody(req, limit, cb) {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
    });
    req.on('end', () => {
        if (size > limit) return cb(new Error('データが大きすぎます'));
        cb(null, Buffer.concat(chunks).toString('utf-8'));
    });
}

// ==========================================================================
// Stream Deck 等からの操作 (/api/control?action=...&val=...)
// ==========================================================================
function applyControl(action, val, team, q) {
    const next = JSON.parse(JSON.stringify(state));
    let effect = null;   // 流す演出動画
    let stop = false;    // 演出動画を止める
    const teamLabel = t => t.name || (team === 'home' ? '左チーム' : '右チーム');
    const teamObj = () => {
        if (team !== 'home' && team !== 'away') throw new Error('team は home か away を指定してください');
        return next[team];
    };
    const num = () => {
        if (val === undefined || !/^-?\d+$/.test(val)) throw new Error(`val に整数を指定してください (${val})`);
        return Number(val);
    };

    switch (action) {
        case 'addScore': {           // 今のQに得点を加える (team=home|away, val=6/3/2/1/-1 など)
            const t = teamObj();
            const i = next.period - 1;
            const add = num();
            const v = t.q[i] + add;
            if (v < 0) throw new Error('得点が0未満になります');
            t.q[i] = v;
            // TD(+6)・FG(+3)は、演出がオンで動画が登録されていれば演出動画を流す
            if (next.effectsOn && add === 6 && t.tdVideo) effect = { video: t.tdVideo, label: `${teamLabel(t)} TD` };
            if (next.effectsOn && add === 3 && next.fgVideo) effect = { video: next.fgVideo, label: 'FG' };
            break;
        }
        case 'playTD': {             // 得点は変えずに、TD演出動画だけ流す (team=home|away)
            const t = teamObj();
            if (!t.tdVideo) throw new Error(`${teamLabel(t)}のTD演出動画が登録されていません`);
            effect = { video: t.tdVideo, label: `${teamLabel(t)} TD` };
            break;
        }
        case 'playFG':               // 得点は変えずに、FG演出動画だけ流す
            if (!next.fgVideo) throw new Error('FG演出動画が登録されていません');
            effect = { video: next.fgVideo, label: 'FG' };
            break;
        case 'playVideo': {          // 得点板のチームに関係なく、指定した動画（videos/ の中）を流す。会場の得点盤を使い、バナーだけを出す場合に、TD・FGを直接流すための操作 (val=videos/ファイル名)
            const err = validateVideo(String(val || ''), '演出動画');
            if (err || !val) throw new Error(err || 'val に流す動画（例: videos/touchdown_fighters.mp4）を指定してください');
            effect = { video: val, label: path.basename(val, path.extname(val)).replace(/^(touchdown_|TD[ _])/i, 'TD ') };
            break;
        }
        case 'stopEffect':           // 流れている演出動画を止めて得点板に戻す
            stop = true;
            break;
        case 'toggleEffects':        // TD・FGで演出動画を流すかのオン・オフ
            next.effectsOn = !next.effectsOn;
            break;
        case 'showBanner':           // 対戦バナーを出す（①から順に、決めた秒数ごとに切り替えて繰り返す）
            if (!next.banner.matches.some(m => m.show)) throw new Error('「表示する」にチェックの入った対戦が1件もないため、バナーを出せません');
            next.banner.active = true;
            next.banner.startedAt = Date.now();
            break;
        case 'hideBanner':           // 得点板に戻る
            next.banner.active = false;
            break;
        case 'toggleBannerFooter':   // バナーのフッター（日付・会場・キックオフ）のあり／なし
            next.banner.footer = !next.banner.footer;
            break;
        case 'showPenalty': {        // 反則の画像をビジョンに出す (val=ファイル名の先頭の番号。例: 6 → 06_10yd_ホールディング.png)
            if (!/^\d+$/.test(val || '')) throw new Error(`val に反則の番号を指定してください (${val})`);
            const hit = listPenalties().filter(p => p.no === Number(val));
            if (hit.length === 0) throw new Error(`番号 ${val} の反則の画像がありません`);
            if (hit.length > 1) throw new Error(`番号 ${val} の反則の画像が複数あります（${hit.map(p => p.path).join('、')}）。番号が重ならないようにしてください`);
            next.penalty = hit[0].path;
            break;
        }
        case 'hidePenalty':          // 反則の表示を消す
            next.penalty = '';
            break;
        case 'mediaPreview': {       // 素材をPREVIEWに入れる（ビジョンには出ない） (val=素材のパス。例: media/1_選手紹介/早稲田/7.QB_99_山田太郎.jpg)
            const e = validateMediaRef(String(val || ''), '素材');
            if (e || !val) throw new Error(e || 'val にPREVIEWへ入れる素材を指定してください');
            if (!mediaFileExists(val)) throw new Error(`素材が見つかりません（${val}）。一覧を読み直してください`);
            next.media.preview = val;
            break;
        }
        case 'mediaTake': {          // PREVIEWの素材をビジョンに出す（val を付けると、その素材を直接出す）
            const ref = val !== undefined ? String(val) : next.media.preview;
            if (!ref) throw new Error('PREVIEWに素材が入っていません。先に一覧から選んでください');
            const e = validateMediaRef(ref, '素材');
            if (e) throw new Error(e);
            if (!mediaFileExists(ref)) throw new Error(`素材が見つかりません（${ref}）。一覧を読み直してください`);
            // 素材のフォルダのもの以外：すでにある反則・演出動画・バナー・得点板の操作を、ここから行う
            if (ref.startsWith('penalties/')) {          // 反則の画像を出す（PREVIEWは、そのまま）
                next.penalty = ref;
                next.media.preview = ref;
                break;
            }
            if (ref.startsWith('videos/')) {             // 演出動画（TD・FG）を流す
                effect = { video: ref, label: path.basename(ref, path.extname(ref)).replace(/^(touchdown_|TD[ _])/i, 'TD ') };
                next.media.preview = ref;
                break;
            }
            if (ref === 'banner:show') {                 // 対戦バナーを出す（出ている素材は下げる。素材が上に重なって、バナーが見えなくなるため）
                if (!next.banner.matches.some(m => m.show)) throw new Error('「表示する」にチェックの入った対戦が1件もないため、バナーを出せません');
                next.banner.active = true;
                next.banner.startedAt = Date.now();
                next.media.program = '';
                next.media.preview = ref;
                break;
            }
            if (ref === 'board:clear') {                 // 得点板に戻す：バナー・素材・反則・演出動画を全部下げる
                next.banner.active = false;
                next.media.program = '';
                next.penalty = '';
                stop = true;
                next.media.preview = ref;
                break;
            }
            next.media.program = ref;
            next.media.startedAt = Date.now();
            // 自動で次へ：同じグループの次の素材をPREVIEWに入れる（最後ならそのまま）
            if (next.media.autoNext) {
                const sib = mediaSibling(ref, 1);
                next.media.preview = sib && sib.target ? sib.target.path : ref;
            } else {
                next.media.preview = ref;
            }
            break;
        }
        case 'mediaNext':
        case 'mediaPrev': {          // PREVIEWを、同じグループの次・前の素材へ動かす
            const cur = next.media.preview;
            if (!cur) throw new Error('PREVIEWに素材が入っていません');
            const sib = mediaSibling(cur, action === 'mediaNext' ? 1 : -1);
            if (!sib) throw new Error(`PREVIEWの素材が一覧に見つかりません（${cur}）。一覧を読み直してください`);
            if (!sib.target) throw new Error(action === 'mediaNext' ? '最後の素材です' : '最初の素材です');
            next.media.preview = sib.target.path;
            break;
        }
        case 'mediaClear':           // 素材を下げる（バナー・得点板に戻る）
            next.media.program = '';
            break;
        case 'mediaEnded': {         // 表示画面からの合図：動画が終わった・素材を出せなかった。いま出している素材（開始時刻が同じもの）だけを下げる
            if (String(next.media.startedAt) !== String(val) || next.media.program === '') return { next: state, effect: null, stop: false, noop: true };
            next.media.program = '';
            break;
        }
        case 'mediaToggleLoop':      // 動画のくり返しの切り替え。val=true/false を付けると、その値にする（管理画面はこちら）
        case 'mediaSetLoop':
            if (val !== undefined && val !== 'true' && val !== 'false') throw new Error('val は true か false を指定してください');
            next.media.loop = val === undefined ? !next.media.loop : val === 'true';
            break;
        case 'mediaSetDynamic':      // 画像の切り替えを、勢いのある演出にするか (val=true/false)
            if (val !== 'true' && val !== 'false') throw new Error('val は true か false を指定してください');
            next.media.dynamic = val === 'true';
            break;
        case 'mediaToggleAutoNext':  // TAKEしたら次を自動でPREVIEWへ、の切り替え（val=true/false で値を指定できる）
        case 'mediaSetAutoNext':
            if (val !== undefined && val !== 'true' && val !== 'false') throw new Error('val は true か false を指定してください');
            next.media.autoNext = val === undefined ? !next.media.autoNext : val === 'true';
            break;
        case 'setPeriod':            // val=1〜5 (5=OT)
            next.period = num();
            break;
        case 'nextPeriod':
            if (next.period >= 5) throw new Error('これ以上先のクォーターはありません');
            next.period += 1;
            break;
        case 'setQ': {               // 得点の直接修正 (team=home|away, q=1〜5, val=0〜199)
            const t = teamObj();
            if (!/^[1-5]$/.test(q || '')) throw new Error(`q に1〜5を指定してください (${q})`);
            const v = num();
            if (v < 0) throw new Error('得点は0以上にしてください');
            t.q[Number(q) - 1] = v;
            break;
        }
        case 'adjustTO':             // team=home|away, val=-1/1
            teamObj().to += num();
            break;
        case 'resetTO':              // 両チームのタイムアウトを3に戻す（後半開始時など）
            next.home.to = 3;
            next.away.to = 3;
            break;
        case 'setPossession':        // val=home|away|none
            next.possession = val;
            break;
        case 'setDown':              // val=1〜4
            next.down = num();
            break;
        case 'setToGo':              // val=1〜99 / GOAL / INCHES
            next.togo = val;
            break;
        case 'setBallOn':            // val=1〜50
            next.ballOn = num();
            break;
        case 'toggleDown':
            next.showDown = !next.showDown;
            break;
        case 'toggleBall':
            next.showBall = !next.showBall;
            break;
        default:
            throw new Error(`不明な操作です (${action})`);
    }
    return { next, effect, stop };
}

// ==========================================================================
// HTTPサーバー
// ==========================================================================
// 1つのアクセスで思わぬエラーが起きても、サーバー全体は止めない（試合中に得点板が止まらないように）
// エラーの内容は黒い画面に記録し、そのアクセスには「サーバー内部のエラー」と返す
const server = http.createServer((req, res) => {
    try {
        handleRequest(req, res);
    } catch (e) {
        console.error(`[エラー] ${req.method} ${req.url} の処理中にエラーが起きました（サーバーは動き続けます）
${e.stack}`);
        if (!res.headersSent) sendJson(res, 500, { error: 'サーバー内部でエラーが起きました' });
        else res.end();
    }
});

function handleRequest(req, res) {
    // アドレスの読み取り（「//」で始まるなどの変わったアドレスでも止まらないよう、必ず自分のサーバーの住所の後ろに付けて読む）
    let reqUrl;
    try {
        reqUrl = new URL(`http://localhost:${PORT}${req.url.startsWith('/') ? '' : '/'}${req.url}`);
    } catch (e) {
        console.error(`[拒否] 読み取れないアドレスです: ${req.url}`);
        return sendJson(res, 400, { error: '正しくないアドレスです' });
    }
    const pathname = reqUrl.pathname;

    // 1. SSE（表示画面・管理画面が接続して、状態の変化を受け取る）
    if (pathname === '/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*'
        });
        res.write('\n');
        clients.push(res);
        res.write(`event: UPDATE_STATE\ndata: ${JSON.stringify(state)}\n\n`);
        req.on('close', () => { clients = clients.filter(c => c !== res); });
        return;
    }

    // 2. 状態の取得・更新（管理画面から「変えた項目だけ」を送る）
    //    例: {"home":{"name":"立命館大学"}} → 左チームの名前だけ変わり、他はそのまま
    if (pathname === '/api/state') {
        if (req.method === 'GET') return sendJson(res, 200, state);
        if (req.method === 'POST') {
            return readBody(req, 1024 * 1024, (err, body) => {
                if (err) return sendJson(res, 413, { error: err.message });
                let next;
                try {
                    const patch = JSON.parse(body);
                    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('送られたデータの形が正しくありません');
                    next = mergePatch(state, patch);
                } catch (e) {
                    console.error(`[更新拒否] ${e.message}`);
                    return sendJson(res, 400, { error: e instanceof SyntaxError ? '送られたデータを読み取れません' : e.message });
                }
                const vErr = commit(next);
                if (vErr) {
                    console.error(`[更新拒否] ${vErr}`);
                    return sendJson(res, 400, { error: vErr });
                }
                sendJson(res, 200, { status: 'ok' });
            });
        }
        return sendJson(res, 405, { error: 'GET か POST で呼び出してください' });
    }

    // 3. ロゴ一覧の取得・ロゴの追加
    if (pathname === '/api/logos') {
        if (req.method === 'GET') {
            const files = fs.readdirSync(LOGO_DIR)
                .filter(f => LOGO_EXTS.includes(path.extname(f).toLowerCase()))
                .sort((a, b) => a.localeCompare(b, 'ja'))
                .map(f => `logos/${f}`);
            return sendJson(res, 200, files);
        }
        if (req.method === 'POST') {
            return readBody(req, MAX_LOGO_BYTES * 1.4, (err, body) => {
                if (err) return sendJson(res, 413, { error: 'ロゴ画像は5MB以内にしてください' });
                let data;
                try {
                    data = JSON.parse(body);
                } catch (e) {
                    return sendJson(res, 400, { error: '送られたデータを読み取れません' });
                }
                const m = /^data:image\/(png|jpeg|svg\+xml|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data.dataUrl || '');
                if (!m) return sendJson(res, 400, { error: 'PNG・JPEG・SVG・WEBP の画像を選んでください' });
                const ext = { 'png': '.png', 'jpeg': '.jpg', 'svg+xml': '.svg', 'webp': '.webp' }[m[1]];
                // ファイル名に使えない文字を取り除く
                const base = path.basename(String(data.filename || ''), path.extname(String(data.filename || '')))
                    .replace(/[\\\/:*?"<>|\s]+/g, '_').slice(0, 60);
                if (!base) return sendJson(res, 400, { error: 'ファイル名が正しくありません' });
                // いったん一時的な名前で保存し、中身がまったく同じロゴが既にあれば、それを使う（同じロゴを増やさない）
                const tmp = path.join(LOGO_DIR, `.upload_${Date.now()}.part`);
                fs.writeFileSync(tmp, Buffer.from(m[2], 'base64'));
                let same;
                try {
                    same = findSameFile(LOGO_DIR, LOGO_EXTS, tmp);
                } catch (e) {
                    fs.rmSync(tmp, { force: true });
                    return sendJson(res, 500, { error: `ロゴを確認できませんでした (${e.code || e.message})` });
                }
                if (same) {
                    fs.rmSync(tmp, { force: true });
                    console.log(`[ロゴ追加] 中身が同じロゴが登録済みのため、それを使います: logos/${same}`);
                    return sendJson(res, 200, { path: `logos/${same}`, reused: true });
                }
                // 中身が違うロゴで名前だけ同じ場合は、上書きせず（使っている設定が変わらないよう）番号を付けて保存する
                let name = base + ext;
                for (let n = 2; fs.existsSync(path.join(LOGO_DIR, name)); n++) name = `${base}_${n}${ext}`;
                try {
                    renameWithRetry(tmp, path.join(LOGO_DIR, name));
                } catch (e) {
                    fs.rmSync(tmp, { force: true });
                    return sendJson(res, 500, { error: `ロゴを保存できませんでした (${e.code || e.message})` });
                }
                console.log(`[ロゴ追加] logos/${name}`);
                sendJson(res, 200, { path: `logos/${name}` });
            });
        }
        return sendJson(res, 405, { error: 'GET か POST で呼び出してください' });
    }

    // 3.5 演出動画の一覧取得・追加（追加はファイルの中身をそのまま送る）
    if (pathname === '/api/videos') {
        if (req.method === 'GET') {
            const files = fs.readdirSync(VIDEO_DIR)
                .filter(f => VIDEO_EXTS.includes(path.extname(f).toLowerCase()))
                .sort((a, b) => a.localeCompare(b, 'ja'))
                .map(f => `videos/${f}`);
            return sendJson(res, 200, files);
        }
        if (req.method === 'POST') {
            const original = String(reqUrl.searchParams.get('filename') || '');
            const ext = path.extname(original).toLowerCase();
            if (!VIDEO_EXTS.includes(ext)) return sendJson(res, 400, { error: 'MP4・WEBM・M4V の動画を選んでください' });
            const base = path.basename(original, path.extname(original)).replace(/[\\\/:*?"<>|\s]+/g, '_').slice(0, 60);
            if (!base) return sendJson(res, 400, { error: 'ファイル名が正しくありません' });
            if (Number(req.headers['content-length'] || 0) > MAX_VIDEO_BYTES) return sendJson(res, 413, { error: '動画は500MB以内にしてください' });
            // 受け取り途中のファイルは一時的な名前で保存し、全部届いてから正式な名前にする
            const tmp = path.join(VIDEO_DIR, `.upload_${Date.now()}.part`);
            const ws = fs.createWriteStream(tmp);
            let size = 0;
            let failed = false;
            const fail = (code, msg) => {
                if (failed) return;
                failed = true;
                ws.destroy();
                fs.rm(tmp, { force: true }, () => {});
                console.error(`[動画追加失敗] ${msg}`);
                sendJson(res, code, { error: msg });
            };
            req.on('data', chunk => {
                size += chunk.length;
                if (size > MAX_VIDEO_BYTES) { fail(413, '動画は500MB以内にしてください'); req.destroy(); }
            });
            req.on('aborted', () => fail(400, '動画の受け取りが途中で止まりました'));
            ws.on('error', e => fail(500, `動画を保存できませんでした (${e.code || e.message})`));
            ws.on('finish', () => {
                if (failed) return;
                if (size === 0) return fail(400, '動画ファイルが空です');
                // 中身がまったく同じ動画が既にあれば、それを使う（同じ動画を増やさない）
                let same;
                try {
                    same = findSameFile(VIDEO_DIR, VIDEO_EXTS, tmp);
                } catch (e) {
                    return fail(500, `動画を確認できませんでした (${e.code || e.message})`);
                }
                if (same) {
                    fs.rmSync(tmp, { force: true });
                    console.log(`[動画追加] 中身が同じ動画が登録済みのため、それを使います: videos/${same}`);
                    return sendJson(res, 200, { path: `videos/${same}`, reused: true });
                }
                // 中身が違う動画で名前だけ同じ場合は、上書きせず番号を付けて保存する
                let name = base + ext;
                for (let n = 2; fs.existsSync(path.join(VIDEO_DIR, name)); n++) name = `${base}_${n}${ext}`;
                try {
                    renameWithRetry(tmp, path.join(VIDEO_DIR, name));
                } catch (e) {
                    return fail(500, `動画を保存できませんでした (${e.code || e.message})`);
                }
                console.log(`[動画追加] videos/${name} (${(size / 1024 / 1024).toFixed(1)}MB)`);
                sendJson(res, 200, { path: `videos/${name}` });
            });
            req.pipe(ws);
            return;
        }
        return sendJson(res, 405, { error: 'GET か POST で呼び出してください' });
    }

    // 3.54 曲の一覧（music/ フォルダの中身。曲を足したときは管理画面の音楽バーの「⟳」で反映）
    if (pathname === '/api/music') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET で呼び出してください' });
        return sendJson(res, 200, listMusic());
    }

    // 3.55 反則画像の一覧（penalties/ フォルダの中身。画像を足したときは管理画面の「一覧を読み直す」で反映）
    if (pathname === '/api/penalties') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET で呼び出してください' });
        return sendJson(res, 200, listPenalties());
    }

    // 3.555 サーバーの時計（管理画面が、自分の時計とのずれを測るため。素材の動画の「出し始めた時刻」はサーバーの時計で記録している）
    if (pathname === '/api/time') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET で呼び出してください' });
        return sendJson(res, 200, { now: Date.now() });
    }

    // 3.56 素材出しの一覧（media/ フォルダの中身。呼ばれるたびに読み直す）
    if (pathname === '/api/media') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET で呼び出してください' });
        try {
            return sendJson(res, 200, listMedia());
        } catch (e) {
            console.error(`[素材一覧エラー] ${e.message}`);
            return sendJson(res, 500, { error: `素材のフォルダを読めませんでした（${e.code || e.message}）` });
        }
    }

    // 3.57 素材の読み込み（管理画面で選んだファイル・フォルダの中身を、media/4_読み込み/<グループ>/ に入れる）
    // ライブと同じく、フォルダに前もって入れなくても、その場で素材出しの一覧に出して、PREVIEW→TAKEで出せるようにする
    if (pathname === '/api/media/upload') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST で呼び出してください' });
        const clean = (s, max) => String(s || '').replace(/[\\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[.\s~]+|[.\s]+$/g, '').slice(0, max);
        // 追加先：cat（種類のフォルダ名）を指定すると、その種類の中へ入れる（グループが空なら、種類の直下）。指定が無ければ従来どおり 4_読み込み/<グループ>
        const reqCat = reqUrl.searchParams.get('cat');
        let cat = MEDIA_IMPORT_CAT;
        if (reqCat) {
            if (reqCat.startsWith('.') || /[\\/:]/.test(reqCat) || reqCat !== clean(reqCat, 80)) return sendJson(res, 400, { error: `追加先の種類の名前が正しくありません（${reqCat}）` });
            const catDirFull = path.join(MEDIA_DIR, reqCat);
            if (reqCat !== MEDIA_IMPORT_CAT && !(fs.existsSync(catDirFull) && fs.statSync(catDirFull).isDirectory())) return sendJson(res, 400, { error: `追加先の種類が見つかりません（${reqCat}）。一覧を読み直してください` });
            cat = reqCat;
        }
        const group = clean(reqUrl.searchParams.get('group'), 60) || (reqCat ? '' : 'ファイル');
        if (reqCat && !group && String(reqUrl.searchParams.get('group') || '').trim() !== '') return sendJson(res, 400, { error: `グループの名前に使えない名前です（${reqUrl.searchParams.get('group')}）。フォルダの名前を変えてから、もう一度選んでください` });
        const original = path.basename(String(reqUrl.searchParams.get('filename') || '').replace(/\\/g, '/'));
        const ext = path.extname(original).toLowerCase();
        if (![...MEDIA_IMAGE_EXTS, ...MEDIA_VIDEO_EXTS].includes(ext)) return sendJson(res, 400, { error: `対応していない形式です（${original}）。PNG・JPEG・WEBP の画像、MP4・WEBM・M4V の動画を選んでください` });
        const base = clean(path.basename(original, path.extname(original)), 100);
        if (!base) return sendJson(res, 400, { error: `ファイル名が正しくありません（${original}）` });
        if (Number(req.headers['content-length'] || 0) > MAX_MEDIA_IMPORT_BYTES) return sendJson(res, 413, { error: `ファイルが大きすぎます（2GBまで）: ${original}` });
        const dir = group ? path.join(MEDIA_DIR, cat, group) : path.join(MEDIA_DIR, cat);
        try {
            fs.mkdirSync(dir, { recursive: true });
        } catch (e) {
            return sendJson(res, 500, { error: `読み込み先のフォルダを作れませんでした（${e.code || e.message}）` });
        }
        // 受け取り途中のファイルは、一時的な名前（頭が「.」なので一覧には出ない）で保存し、全部届いてから正式な名前にする
        const tmp = path.join(dir, `.upload_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.part`);
        const ws = fs.createWriteStream(tmp);
        let size = 0;
        let failed = false;
        const fail = (code, msg) => {
            if (failed) return;
            failed = true;
            ws.destroy();
            fs.rm(tmp, { force: true }, () => {});
            console.error(`[素材読み込み失敗] ${msg}`);
            sendJson(res, code, { error: msg });
        };
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_MEDIA_IMPORT_BYTES) { fail(413, `ファイルが大きすぎます（2GBまで）: ${original}`); req.destroy(); }
        });
        req.on('aborted', () => fail(400, `受け取りが途中で止まりました（${original}）`));
        ws.on('error', e => fail(500, `保存できませんでした（${original}：${e.code || e.message}）`));
        ws.on('finish', () => {
            if (failed) return;
            if (size === 0) return fail(400, `ファイルが空です（${original}）`);
            const rel = n => group ? `media/${cat}/${group}/${n}` : `media/${cat}/${n}`;
            // 中身がまったく同じファイルが、この読み込み先にすでにあれば、それを使う（同じ素材を増やさない）
            let same;
            try {
                same = findSameFile(dir, [...MEDIA_IMAGE_EXTS, ...MEDIA_VIDEO_EXTS], tmp);
            } catch (e) {
                return fail(500, `確認できませんでした（${original}：${e.code || e.message}）`);
            }
            if (same) {
                fs.rmSync(tmp, { force: true });
                console.log(`[素材読み込み] 中身が同じ素材が読み込み済みのため、それを使います: ${rel(same)}`);
                return sendJson(res, 200, { path: rel(same), reused: true });
            }
            // 中身が違うのに名前が同じときは、上書きせず番号を付けて保存する
            let name = base + ext;
            for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${base}_${n}${ext}`;
            try {
                renameWithRetry(tmp, path.join(dir, name));
            } catch (e) {
                return fail(500, `保存できませんでした（${original}：${e.code || e.message}）`);
            }
            console.log(`[素材読み込み] ${rel(name)} (${(size / 1024 / 1024).toFixed(1)}MB)`);
            sendJson(res, 200, { path: rel(name) });
        });
        req.pipe(ws);
        return;
    }

    // 3.58 素材の削除（完全には消さない：data/media_deleted/<日時>/ に、元と同じ場所の形のまま移す。戻すときは、そこから media/ へ戻す）
    //   path=media/<種類>/<グループ>/<ファイル>（ファイル1つ）／ cat=<種類>&group=<グループ>（グループごと）
    //   いまビジョンに出している素材は、削除しない。PREVIEWに入っているものは、PREVIEWを空にしてから移す
    if (pathname === '/api/media/delete') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST で呼び出してください' });
        const ref = reqUrl.searchParams.get('path') || '';
        const dCat = reqUrl.searchParams.get('cat') || '';
        const dGroup = reqUrl.searchParams.get('group') || '';
        const badSeg = x => x === '' || x === '.' || x === '..' || x.startsWith('.') || /[\\/:]/.test(x);
        let segs, isGroup = false, root = 'media', rootDir = MEDIA_DIR;   // 演出動画（videos/）も、同じ方法で削除できる
        if (ref) {
            if (validateMediaRef(ref, '素材') || !(ref.startsWith('media/') || ref.startsWith('videos/'))) return sendJson(res, 400, { error: `削除できない素材の指定です（${ref}）` });
            if (ref.startsWith('videos/')) { root = 'videos'; rootDir = VIDEO_DIR; }
            segs = ref.split('/').slice(1);
        } else if (dCat && dGroup) {
            if (badSeg(dCat) || badSeg(dGroup)) return sendJson(res, 400, { error: '削除するグループの指定が正しくありません' });
            segs = [dCat, dGroup];
            isGroup = true;
        } else {
            return sendJson(res, 400, { error: '削除する素材（path）か、グループ（cat と group）を指定してください' });
        }
        const full = path.join(rootDir, ...segs);
        if (!full.startsWith(rootDir + path.sep)) return sendJson(res, 400, { error: '削除できない場所です' });
        let st;
        try {
            st = fs.statSync(full);
        } catch (e) {
            if (e.code === 'ENOENT') return sendJson(res, 404, { error: '素材が見つかりません。一覧を読み直してください' });
            console.error(`[素材削除失敗] 確認できませんでした: ${segs.join('/')}: ${e.code || e.message}`);
            return sendJson(res, 500, { error: `素材を確認できませんでした（${e.code || e.message}）` });
        }
        if (isGroup !== st.isDirectory()) return sendJson(res, 400, { error: '指定が正しくありません' });
        const lc = x => String(x).toLowerCase();
        const within = r => isGroup ? lc(r).startsWith(lc(`${root}/${segs.join('/')}/`)) : lc(r) === lc(`${root}/${segs.join('/')}`);
        if (within(state.media.program)) return sendJson(res, 409, { error: 'いまビジョンに出している素材は、削除できません。先に「素材を下げる」を押してください' });
        // チームのTD演出動画・FG演出動画として登録されている動画は、削除しない（消すと、得点板の操作が「ファイルが見つかりません」で止まるため）
        if (root === 'videos' && !isGroup) {
            const me = lc(`videos/${segs[0]}`);
            if (lc(state.home.tdVideo) === me || lc(state.away.tdVideo) === me) return sendJson(res, 409, { error: 'チームのTD演出動画として登録されているため、削除できません。先に、チームの設定で「未登録」か別の動画にしてください' });
            if (lc(state.fgVideo) === me) return sendJson(res, 409, { error: 'FG演出動画として登録されているため、削除できません。先に、FGの設定で「未登録」か別の動画にしてください' });
        }
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..+$/, '') + '_' + Math.random().toString(36).slice(2, 6);
        const destSegs = root === 'videos' ? ['videos', ...segs] : segs;     // 動画は videos/ の形のまま移す（media の素材と区別できるように）
        const dest = path.join(DATA_DIR, 'media_deleted', stamp, ...destSegs);
        try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            renameWithRetry(full, dest);
        } catch (e) {
            console.error(`[素材削除失敗] ${root}/${segs.join('/')}: ${e.code || e.message}`);
            return sendJson(res, 500, { error: `削除できませんでした（${e.code || e.message}）` });
        }
        console.log(`[素材削除] ${root}/${segs.join('/')} → data/media_deleted/${stamp}/（完全には消していません）`);
        // PREVIEWに入っていた素材を削除したときは、PREVIEWを空にする（無い素材をTAKEしてしまわないように）
        if (within(state.media.preview)) {
            const next = JSON.parse(JSON.stringify(state));
            next.media.preview = '';
            const vErr = commit(next);
            if (vErr) {
                console.error(`[素材削除] PREVIEWを空にできませんでした: ${vErr}`);
                broadcastEvent('MEDIA_CHANGED', {});
                return sendJson(res, 500, { error: `素材は削除しましたが、PREVIEWを空にできませんでした（${vErr}）。PREVIEWを選び直してください` });
            }
        }
        let warning = '';
        if (root === 'videos' && !isGroup) {
            // 横長版（videos/wide/ の同じ名前）があれば、いっしょに移す（残すと、同じ名前で入れ直したときに古い横長版が流れるため）
            const wideFull = path.join(VIDEO_DIR, 'wide', segs[0]);
            let hasWide = true;
            try {
                fs.statSync(wideFull);
            } catch (e) {
                if (e.code !== 'ENOENT') {
                    console.error(`[素材削除失敗] 横長版を確認できません videos/wide/${segs[0]}: ${e.code || e.message}`);
                    broadcastEvent('MEDIA_CHANGED', {});
                    return sendJson(res, 500, { error: `動画は削除しましたが、横長版（videos/wide/${segs[0]}）を確認できませんでした（${e.code || e.message}）。手で確かめてください` });
                }
                hasWide = false;
            }
            if (hasWide) {
                try {
                    const wideDest = path.join(DATA_DIR, 'media_deleted', stamp, 'videos', 'wide', segs[0]);
                    fs.mkdirSync(path.dirname(wideDest), { recursive: true });
                    renameWithRetry(wideFull, wideDest);
                    console.log(`[素材削除] videos/wide/${segs[0]} も移しました`);
                } catch (e) {
                    console.error(`[素材削除失敗] 横長版 videos/wide/${segs[0]}: ${e.code || e.message}`);
                    broadcastEvent('MEDIA_CHANGED', {});
                    return sendJson(res, 500, { error: `動画は削除しましたが、横長版（videos/wide/${segs[0]}）を移せませんでした（${e.code || e.message}）。手で移してください` });
                }
            }
            // 保存データのバックアップ（data/state*.json）が、この動画を指していないか。指していると、バックアップを戻したときにサーバーが起動しない
            const me = lc(`videos/${segs[0]}`);
            const users = [];
            let names = [];
            try { names = fs.readdirSync(DATA_DIR).filter(f => /^state.*\.json$/i.test(f) && f.toLowerCase() !== path.basename(STATE_FILE).toLowerCase()); } catch (e) { console.error(`[素材削除] data フォルダを読めません: ${e.code || e.message}`); }
            for (const f of names) {
                try {
                    if (lc(fs.readFileSync(path.join(DATA_DIR, f), 'utf8')).includes(me)) users.push(f);
                } catch (e) {
                    console.error(`[素材削除] ${f} を読めませんでした: ${e.code || e.message}`);
                    users.push(`${f}（読めなかったため、確かめられていません）`);
                }
            }
            if (users.length) {
                warning = `保存データのバックアップ（${users.join('、')}）が、この動画を指しています。そのバックアップを戻すときは、先に、この動画を data\\media_deleted から videos へ戻してください`;
                console.error(`[素材削除] 注意: ${warning}`);
            }
        }
        broadcastEvent('MEDIA_CHANGED', {});
        return sendJson(res, 200, { status: 'ok', moved: `data/media_deleted/${stamp}/${destSegs.join('/')}`, ...(warning ? { warning } : {}) });
    }

    // 3.6 表示画面からのお知らせ（動画が再生できなかった等）を管理画面へ伝える
    if (pathname === '/api/notice' && req.method === 'POST') {
        return readBody(req, 4096, (err, body) => {
            let message;
            try { message = String(JSON.parse(body).message || '').slice(0, 300); } catch (e) { message = ''; }
            if (!message) return sendJson(res, 400, { error: 'お知らせの内容がありません' });
            console.error(`[表示画面からのお知らせ] ${message}`);
            broadcastEvent('NOTICE', { message });
            sendJson(res, 200, { status: 'ok' });
        });
    }

    // 4. Stream Deck 等からの操作
    if (pathname === '/api/control') {
        const { action, val, team, q } = Object.fromEntries(reqUrl.searchParams);
        let result;
        try {
            result = applyControl(action, val, team, q);
        } catch (e) {
            console.error(`[操作拒否] ${action}: ${e.message}`);
            return sendJson(res, 400, { error: e.message });
        }
        if (result.noop) return sendJson(res, 200, { status: 'ok', state, effect: null });   // 何も変えない合図（すでに下がっている素材への「終わった」など）
        const vErr = commit(result.next);
        if (vErr) {
            console.error(`[操作拒否] ${action}: ${vErr}`);
            return sendJson(res, 400, { error: vErr });
        }
        if (result.effect) {
            broadcastEvent('PLAY_EFFECT', result.effect);
            console.log(`[演出] ${result.effect.label} (${result.effect.video})`);
        }
        if (result.stop) broadcastEvent('STOP_EFFECT', {});
        console.log(`[操作] ${action} team=${team || '-'} val=${val === undefined ? '-' : val}`);
        return sendJson(res, 200, { status: 'ok', state, effect: result.effect });
    }

    // 5. 画面ファイルの配信
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(pathname);
    } catch (e) {
        res.writeHead(400);
        return res.end('Bad Request');
    }
    const filePath = path.join(__dirname, decodedPath === '/' ? 'dashboard.html' : decodedPath);
    // フォルダの外や保存データへのアクセスは禁止
    if (!filePath.startsWith(__dirname + path.sep) || filePath.startsWith(DATA_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }
    const types = {
        '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac'
    };
    const contentType = types[path.extname(filePath).toLowerCase()];
    if (!contentType) {
        res.writeHead(404);
        return res.end('Not Found');
    }
    // 動画・曲は大きいので少しずつ送る。再生の途中から読み込めるよう「範囲指定（Range）」にも対応する
    if (contentType.startsWith('video/') || contentType.startsWith('audio/')) {
        return fs.stat(filePath, (error, st) => {
            if (error) {
                res.writeHead(error.code === 'ENOENT' ? 404 : 500);
                return res.end(error.code === 'ENOENT' ? 'Not Found' : 'Server Error');
            }
            const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
            if (m && (m[1] !== '' || m[2] !== '')) {
                let start = m[1] === '' ? st.size - Number(m[2]) : Number(m[1]);
                let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : st.size - 1;
                end = Math.min(end, st.size - 1);
                if (start < 0 || start > end) {
                    res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
                    return res.end();
                }
                res.writeHead(206, {
                    'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache',
                    'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1
                });
                const part = fs.createReadStream(filePath, { start, end });
                res.on('close', () => part.destroy());   // 相手が閉じたら、ファイルの読み込みをやめる（つかんだままにしない）
                part.on('error', e => { console.error(`[配信エラー] ${filePath}: ${e.code || e.message}`); res.destroy(); });
                return part.pipe(res);
            }
            res.writeHead(200, { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Content-Length': st.size });
            const whole = fs.createReadStream(filePath);
            res.on('close', () => whole.destroy());
            whole.on('error', e => { console.error(`[配信エラー] ${filePath}: ${e.code || e.message}`); res.destroy(); });
            whole.pipe(res);
        });
    }

    fs.readFile(filePath, (error, content) => {
        if (error) {
            res.writeHead(error.code === 'ENOENT' ? 404 : 500);
            return res.end(error.code === 'ENOENT' ? 'Not Found' : 'Server Error');
        }
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
        res.end(content);
    });
}

// ==========================================================================
// 起動（「--open」付きで起動したときは、準備ができた後に管理画面をブラウザで開く）
// ==========================================================================
const OPEN_DASHBOARD = process.argv.includes('--open');
const DASHBOARD_URL = `http://localhost:${PORT}/`;

// いつも使っているブラウザで管理画面を開く（Windowsは start、Macは open コマンド）
function openDashboard() {
    const onDone = err => {
        if (err) console.error(`[エラー] 管理画面を自動で開けませんでした。ブラウザで ${DASHBOARD_URL} を開いてください (${err.message})`);
    };
    const cp = require('child_process');
    if (process.platform === 'win32') cp.exec(`start "" "${DASHBOARD_URL}"`, onDone);
    else if (process.platform === 'darwin') cp.execFile('open', [DASHBOARD_URL], onDone);
    else cp.execFile('xdg-open', [DASHBOARD_URL], onDone);
    console.log('   → 管理画面をブラウザで開きました');
}

server.on('error', err => {
    if (err.code !== 'EADDRINUSE') throw err;
    // 3006番がすでに使われている：得点板のサーバーがもう動いているのかを確かめる
    http.get(`http://localhost:${PORT}/api/state`, res => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => {
            let isScoreboard = false;
            try { isScoreboard = res.statusCode === 200 && validateState(JSON.parse(body)) === null; } catch (e) { isScoreboard = false; }
            if (isScoreboard) {
                console.log('得点板のサーバーは、すでに起動しています（この画面は閉じて大丈夫です）。');
                if (OPEN_DASHBOARD) openDashboard();
                setTimeout(() => process.exit(0), 500);
            } else {
                console.error(`[エラー] ${PORT}番を別のソフトが使っているため、起動できません。そのソフトを終了してからもう一度起動してください。`);
                process.exit(1);
            }
        });
    }).on('error', e => {
        console.error(`[エラー] ${PORT}番が使えないため、起動できません (${e.message})`);
        process.exit(1);
    });
});

// 反則・音楽のフォルダが無ければ作る（以前の版から更新したときなど。作ったことは記録に残す）
[[PENALTY_DIR, '反則の画像'], [MUSIC_DIR, '音楽'], [MEDIA_DIR, '素材出しの素材']].forEach(([dir, label]) => {
    if (fs.existsSync(dir)) return;
    fs.mkdirSync(dir, { recursive: true });
    console.log(`[起動] ${label}のフォルダが無かったため作りました: ${dir}`);
});

// 素材フォルダの見張り：5秒ごとに、フォルダの中身（名前・大きさ・更新時刻）が変わったかを調べ、変わったら管理画面に知らせる
// （立命館のスライドなどを後から入れたとき、サーバーを再起動せず・ボタンを押さなくても、一覧が新しくなる）
function mediaSignature() {
    const parts = [];
    (function walk(dir, depth) {
        fs.readdirSync(dir, { withFileTypes: true }).forEach(d => {
            if (d.name.startsWith('.') || d.name.startsWith('~$')) return;
            const full = path.join(dir, d.name);
            if (d.isDirectory()) { parts.push(`D:${full}`); if (depth < 3) walk(full, depth + 1); }
            else { const st = fs.statSync(full); parts.push(`F:${full}:${st.size}:${st.mtimeMs}`); }
        });
    })(MEDIA_DIR, 1);
    return parts.sort().join('|');
}
let mediaSigLast = null;
let mediaWatchFailed = false;
setInterval(() => {
    try {
        const sig = mediaSignature();
        mediaWatchFailed = false;
        if (mediaSigLast !== null && sig !== mediaSigLast) {
            console.log('[素材] 素材フォルダの中身が変わりました。管理画面の一覧を更新します');
            broadcastEvent('MEDIA_CHANGED', {});
        }
        mediaSigLast = sig;
    } catch (e) {
        if (!mediaWatchFailed) console.error(`[素材] 素材フォルダを見張れません（${e.code || e.message}）`);
        mediaWatchFailed = true;
    }
}, 5000);

server.listen(PORT, () => {
    console.log('======================================================================');
    console.log(' スタジアムビジョン得点板 サーバー起動中');
    console.log(`   管理画面 : ${DASHBOARD_URL}`);
    console.log(`   表示画面 : ${DASHBOARD_URL}scoreboard.html`);
    console.log('======================================================================');
    if (OPEN_DASHBOARD) openDashboard();
});

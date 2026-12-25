/* ==========================================================================
   動画の「くり返す区間」（ロゴ動画）
   - 管理画面の「動画をくり返す」をONにしたとき、ここに書いてある動画は、最初から最後を回すのではなく、
     「from（秒）から to（秒）まで」を、くり返し流す。導入（ロゴが出る動き）は、最初の1回だけ見える
   - ロゴ動画は、導入のあと、炎が約10.8秒（324コマ）ごとに同じ絵に戻る。区間の長さは、その整数倍にしてある
     （区間の終わりから頭に戻っても、炎の動きがつながる）。つなぎ目で、画面が1コマ分止まることがある
   - ここに書いていない動画は、ふつうに、最初から最後までをくり返す
   - ロゴ動画を作り直したときは、区間が変わることがある。チームロゴ動画フォルダの「作成スクリプト\make_media_loops.py」で、このファイルを作り直す
   - 表示画面（scoreboard.html）と、管理画面（dashboard.html）が、この1つのファイルを読む
   ========================================================================== */
const MEDIA_LOOPS = {
    "media/3_ロゴ動画/中京大学ロゴ_1500x420.mp4": { from: 8.341667, to: 84.017267 },   // コマ 250〜2518（炎7ループ分）
    "media/3_ロゴ動画/早稲田大学ロゴ_1500x420.mp4": { from: 7.007, to: 82.6826 },   // コマ 210〜2478（炎7ループ分）
    "media/3_ロゴ動画/立命館大学ロゴ_1500x420.mp4": { from: 8.341667, to: 84.017267 },   // コマ 250〜2518（炎7ループ分）
    "media/3_ロゴ動画/関西学院大学ロゴ_1500x420.mp4": { from: 8.341667, to: 84.017267 }   // コマ 250〜2518（炎7ループ分）
};

// 名前の文字の組み合わせ方（全角・半角の合成など）が違っても、同じ名前として探せるように、そろえて引く
const MEDIA_LOOPS_NORM = new Map(Object.entries(MEDIA_LOOPS).map(([k, v]) => [k.normalize("NFC"), v]));

// その素材の、くり返す区間（無ければ null）
function mediaLoopSegment(ref) {
    return MEDIA_LOOPS_NORM.get(String(ref).normalize("NFC")) || null;
}

// くり返しONで、出し始めてから elapsed 秒たったとき、動画の中の位置（秒）。表示画面と管理画面で、同じ計算をする
function mediaLoopPosition(ref, elapsed, dur) {
    const seg = mediaLoopSegment(ref);
    if (!seg) return elapsed % dur;
    if (elapsed < seg.to) return elapsed;
    return seg.from + ((elapsed - seg.from) % (seg.to - seg.from));
}
